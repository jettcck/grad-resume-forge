"""SSE 流式 Agent Loop (`/v1/agent/run`) 测试。"""

from __future__ import annotations

import json

import httpx
import pytest

from .helpers import CountingHandler, chat_response, make_client, rewrites_json


def _parse_sse(body: str) -> list[tuple[str, dict]]:
    events: list[tuple[str, dict]] = []
    for block in body.strip().split("\n\n"):
        if not block.strip():
            continue
        event_name = "message"
        data_lines: list[str] = []
        for line in block.splitlines():
            if line.startswith("event:"):
                event_name = line.split(":", 1)[1].strip()
            elif line.startswith("data:"):
                data_lines.append(line.split(":", 1)[1].strip())
        if data_lines:
            events.append((event_name, json.loads("\n".join(data_lines))))
    return events


@pytest.mark.anyio
async def test_agent_run_happy_path_streams_sse_and_completes():
    handler = CountingHandler(
        [chat_response(rewrites_json({"b1": "优化 Redis 缓存架构，接口 P99 耗时降低 40%，QPS 提升至 3000"}))]
    )
    async with make_client(handler) as client:
        resp = await client.post(
            "/v1/agent/run",
            json={
                "bullets": [{"id": "b1", "text": "优化了缓存，延迟降了 40%，QPS 到 3000"}],
                "job_description": "后端开发，熟悉 Redis 与高并发",
                "max_chars": 60,
                "max_rounds": 2,
                "top_k": 3,
            },
        )
    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith("text/event-stream")

    events = _parse_sse(resp.text)
    names = [name for name, _ in events]
    assert names[0] == "run_started"
    assert "step" in names
    assert names[-1] == "done"

    steps = [data for name, data in events if name == "step"]
    assert steps[0]["step"] == "retrieve_knowledge"
    assert steps[1]["step"] == "rewrite_round"
    assert steps[1]["round"] == 1
    assert steps[1]["accepted"] == 1
    assert steps[1]["rejected"] == 0

    done = events[-1][1]
    assert done["status"] == "COMPLETED"
    assert done["rounds_used"] == 1
    assert done["accepted"] == 1
    assert done["rejected"] == 0
    assert done["rewrites"][0]["rejected"] is False
    assert handler.calls == 1


@pytest.mark.anyio
async def test_agent_run_retries_rejected_bullet_with_feedback():
    seen_prompts: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        seen_prompts.append(body["messages"][-1]["content"])
        if len(seen_prompts) == 1:
            # 第一轮故意丢掉数字 40%
            return chat_response(rewrites_json({"b1": "优化缓存架构，大幅降低接口延迟"}))
        # 第二轮收到 feedback 后补回数字 40%
        return chat_response(rewrites_json({"b1": "优化缓存架构，接口延迟降低 40%"}))

    async with make_client(handler) as client:
        resp = await client.post(
            "/v1/agent/run",
            json={
                "bullets": [{"id": "b1", "text": "优化缓存，延迟降低 40%"}],
                "max_chars": 60,
                "max_rounds": 2,
                "top_k": 0,
            },
        )
    assert resp.status_code == 200
    events = _parse_sse(resp.text)
    done = events[-1][1]
    assert done["status"] == "COMPLETED"
    assert done["rounds_used"] == 2
    assert done["accepted"] == 1
    assert done["rejected"] == 0
    assert len(seen_prompts) == 2
    assert "numbers_lost" in seen_prompts[1]


@pytest.mark.anyio
async def test_agent_run_partial_when_second_round_upstream_fails():
    handler = CountingHandler(
        [
            # Round 1: b1 passes, b2 loses number
            chat_response(
                rewrites_json(
                    {
                        "b1": "重构订单服务，峰值 QPS 提升至 2000",
                        "b2": "优化数据库索引，查询速度显著提升",
                    }
                )
            ),
            # Round 2: upstream 500
            httpx.Response(500, json={"error": "upstream down"}),
        ]
    )
    async with make_client(handler, llm_max_attempts=1) as client:
        resp = await client.post(
            "/v1/agent/run",
            json={
                "bullets": [
                    {"id": "b1", "text": "重构订单服务，QPS 达到 2000"},
                    {"id": "b2", "text": "优化 SQL 索引，查询耗时减少 50%"},
                ],
                "max_rounds": 2,
                "top_k": 0,
            },
        )
    assert resp.status_code == 200
    events = _parse_sse(resp.text)
    names = [name for name, _ in events]
    assert "error" in names
    assert names[-1] == "done"

    done = events[-1][1]
    assert done["status"] == "PARTIAL"
    assert done["accepted"] == 1
    assert done["rejected"] == 1
    by_id = {item["id"]: item for item in done["rewrites"]}
    assert by_id["b1"]["rejected"] is False
    assert by_id["b2"]["rejected"] is True
    assert by_id["b2"]["reason"] == "numbers_lost"


@pytest.mark.anyio
async def test_agent_run_failed_on_unparseable_payload():
    handler = CountingHandler([chat_response("这不是合法 JSON")])
    async with make_client(handler) as client:
        resp = await client.post(
            "/v1/agent/run",
            json={
                "bullets": [{"id": "b1", "text": "搭建监控告警，故障恢复缩短 30%"}],
                "max_rounds": 2,
                "top_k": 0,
            },
        )
    assert resp.status_code == 200
    events = _parse_sse(resp.text)
    names = [name for name, _ in events]
    assert "error" in names
    assert names[-1] == "done"
    err = next(data for name, data in events if name == "error")
    assert err["code"] == "upstream_bad_payload"
    done = events[-1][1]
    assert done["status"] == "FAILED"
    assert done["accepted"] == 0
    assert done["rejected"] == 1
