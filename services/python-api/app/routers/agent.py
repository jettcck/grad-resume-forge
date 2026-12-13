"""SSE 流式 Agent Loop 接口：检索 → 改写 → 确定性门控 → 失败带反馈自动重试。

与单次 `/v1/rewrite/bullets` 不同，`/v1/agent/run` 以 Server-Sent Events (SSE)
逐步推送执行轨迹：
1. `run_started`：初始化本次运行元信息
2. `step` (`retrieve_knowledge`)：从 BM25 题库检索相关参考片段
3. `step` (`rewrite_round`)：多轮改写 + 确定性校验（数字保全 / 长度上限 / 缺漏检查），
   被拒绝的条目会携带拒绝原因自动进入下一轮修复
4. `error`（可选）：上游模型异常或输出不可解析时输出结构化错误事件而不中断流协议
5. `done`：输出最终状态 (`COMPLETED` / `PARTIAL` / `FAILED`)、结果列表与完整 trace
"""

from __future__ import annotations

import json
import time
import uuid
from collections.abc import AsyncIterator

from fastapi import APIRouter, Request
from fastapi.responses import StreamingResponse

from ..llm import LlmError
from ..prompts import PROMPT_VERSION, build_messages
from ..schemas import AgentRunRequest, Bullet, RewrittenBullet, keeps_all_numbers
from .rewrite import parse_rewrites

router = APIRouter(prefix="/v1/agent", tags=["agent"])


def _sse(event: str, data: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def _validate_round(
    pending: list[Bullet],
    mapping: dict[str, str],
    max_chars: int,
) -> tuple[list[RewrittenBullet], list[tuple[Bullet, RewrittenBullet]]]:
    accepted: list[RewrittenBullet] = []
    rejected: list[tuple[Bullet, RewrittenBullet]] = []
    for bullet in pending:
        text = mapping.get(bullet.id)
        if text is None:
            rejected.append(
                (
                    bullet,
                    RewrittenBullet(
                        id=bullet.id,
                        text=bullet.text,
                        kept_numbers=True,
                        rejected=True,
                        reason="missing_in_response",
                    ),
                )
            )
            continue

        if not keeps_all_numbers(bullet.text, text):
            rejected.append(
                (
                    bullet,
                    RewrittenBullet(
                        id=bullet.id,
                        text=bullet.text,
                        kept_numbers=False,
                        rejected=True,
                        reason="numbers_lost",
                    ),
                )
            )
            continue

        if len(text) > max_chars:
            rejected.append(
                (
                    bullet,
                    RewrittenBullet(
                        id=bullet.id,
                        text=text,
                        kept_numbers=True,
                        rejected=True,
                        reason="too_long",
                    ),
                )
            )
            continue

        accepted.append(
            RewrittenBullet(id=bullet.id, text=text, kept_numbers=True, rejected=False)
        )
    return accepted, rejected


@router.post("/run", summary="流式 Agent Loop（检索 → 改写 → 门控 → 自动重试）")
async def run_agent(payload: AgentRunRequest, request: Request) -> StreamingResponse:
    state = request.app.state

    async def event_stream() -> AsyncIterator[str]:
        run_id = uuid.uuid4().hex[:12]
        started = time.perf_counter()
        trace: list[dict] = []

        yield _sse(
            "run_started",
            {
                "run_id": run_id,
                "bullets": len(payload.bullets),
                "max_rounds": payload.max_rounds,
                "model": state.settings.llm_model,
                "prompt_version": PROMPT_VERSION,
            },
        )

        # Step 1: BM25 知识检索
        context_snippets: list[str] = []
        if payload.top_k > 0:
            t0 = time.perf_counter()
            query_parts = [payload.job_description.strip()] + [b.text for b in payload.bullets]
            query_text = " ".join(part for part in query_parts if part)[:200].strip()
            hits = []
            if query_text:
                index = state.domain_index(payload.domain) if payload.domain else state.index
                hits = index.search(query_text, payload.top_k)
                context_snippets = [h.doc.text[:90] for h in hits if h.doc.text]
            retrieve_ms = int((time.perf_counter() - t0) * 1000)
            step_data = {
                "step": "retrieve_knowledge",
                "hits": len(hits),
                "top_ids": [h.id for h in hits],
                "latency_ms": retrieve_ms,
            }
            trace.append(step_data)
            yield _sse("step", step_data)

        # Step 2: 多轮改写 + 确定性门控 + 带反馈重试
        pending: list[Bullet] = list(payload.bullets)
        accepted_map: dict[str, RewrittenBullet] = {}
        last_rejected: dict[str, RewrittenBullet] = {}
        feedback_notes: list[str] = []
        rounds_used = 0

        for round_idx in range(1, payload.max_rounds + 1):
            if not pending:
                break
            rounds_used = round_idx
            t0 = time.perf_counter()

            jd_sections: list[str] = []
            if payload.job_description.strip():
                jd_sections.append(payload.job_description.strip())
            if context_snippets:
                jd_sections.append("参考知识片段：\n" + "\n".join(f"- {s}" for s in context_snippets[:3]))
            if feedback_notes:
                jd_sections.append("上一轮校验未通过，请务必修正：\n" + "\n".join(feedback_notes))
            enriched_jd = "\n\n".join(jd_sections)

            messages = build_messages(
                [b.model_dump() for b in pending],
                enriched_jd,
                payload.max_chars,
            )

            try:
                reply = await state.llm.chat(messages)
            except LlmError as exc:
                err_info = exc.to_payload().get("error", {})
                err_data = {
                    "round": round_idx,
                    "code": err_info.get("code", "upstream_error"),
                    "message": err_info.get("message", str(exc)),
                    "upstream_status": err_info.get("upstream_status"),
                }
                trace.append({"step": "error", **err_data})
                yield _sse("error", err_data)
                break

            if reply.attempts > 1:
                state.metrics.llm_retry_total += reply.attempts - 1

            try:
                mapping = parse_rewrites(reply.content)
            except (ValueError, json.JSONDecodeError) as exc:
                err_data = {
                    "round": round_idx,
                    "code": "upstream_bad_payload",
                    "message": f"无法解析模型输出：{exc}",
                    "upstream_status": None,
                }
                trace.append({"step": "error", **err_data})
                yield _sse("error", err_data)
                break

            round_accepted, round_rejected = _validate_round(pending, mapping, payload.max_chars)
            for item in round_accepted:
                accepted_map[item.id] = item
                last_rejected.pop(item.id, None)

            next_pending: list[Bullet] = []
            feedback_notes = []
            for bullet, rej in round_rejected:
                last_rejected[bullet.id] = rej
                next_pending.append(bullet)
                feedback_notes.append(f"- id={bullet.id}: 失败原因={rej.reason}")

            round_ms = int((time.perf_counter() - t0) * 1000)
            step_data = {
                "step": "rewrite_round",
                "round": round_idx,
                "requested": len(pending),
                "accepted": len(round_accepted),
                "rejected": len(round_rejected),
                "attempts": reply.attempts,
                "latency_ms": round_ms,
            }
            trace.append(step_data)
            yield _sse("step", step_data)

            pending = next_pending

        # 汇总最终结果
        final_rewrites: list[RewrittenBullet] = []
        for bullet in payload.bullets:
            if bullet.id in accepted_map:
                final_rewrites.append(accepted_map[bullet.id])
            elif bullet.id in last_rejected:
                final_rewrites.append(last_rejected[bullet.id])
            else:
                final_rewrites.append(
                    RewrittenBullet(
                        id=bullet.id,
                        text=bullet.text,
                        kept_numbers=True,
                        rejected=True,
                        reason="aborted_on_error",
                    )
                )

        accepted_count = len(accepted_map)
        rejected_count = len(payload.bullets) - accepted_count
        if accepted_count == len(payload.bullets):
            status = "COMPLETED"
        elif accepted_count > 0:
            status = "PARTIAL"
        else:
            status = "FAILED"

        state.metrics.rewrite_total += 1
        state.metrics.rewrite_rejected_total += rejected_count

        total_ms = int((time.perf_counter() - started) * 1000)
        yield _sse(
            "done",
            {
                "run_id": run_id,
                "status": status,
                "rounds_used": rounds_used,
                "accepted": accepted_count,
                "rejected": rejected_count,
                "rewrites": [item.model_dump() for item in final_rewrites],
                "trace": trace,
                "latency_ms": total_ms,
            },
        )

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
