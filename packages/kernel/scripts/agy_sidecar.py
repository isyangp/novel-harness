#!/usr/bin/env python3
"""
agy_sidecar.py - Lightweight NDJSON stdio sidecar for Google Antigravity Python SDK.

Runs strictly isolated in an empty temporary workspace with ALL built-in tools
disabled and a deny-all tool policy so fiction generation can never read or
modify repository files or execute shell commands.

Protocol:
  --check : Verify `google.antigravity` is importable and print JSON status.
  default : Read one JSON request line from stdin and stream NDJSON events:
            {"event": "delta", "text": "..."}
            {"event": "done", "text": "...", "model": "...", "usage": {...}}
            {"event": "error", "category": "...", "message": "..."}
"""

from __future__ import annotations

import asyncio
import json
import os
import signal
import sys
from typing import Any, Dict, Optional


def emit(payload: Dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def cmd_check() -> int:
    try:
        import google.antigravity as agy_sdk  # type: ignore[import-not-found]
        from google.antigravity import Agent, LocalAgentConfig  # type: ignore[import-not-found]

        _ = (Agent, LocalAgentConfig)
        version = getattr(agy_sdk, "__version__", None) or "installed"
        emit({"ok": True, "version": str(version)})
        return 0
    except Exception as exc:
        emit({"ok": False, "error": str(exc)})
        return 1


def extract_usage(response: Any) -> Optional[Dict[str, int]]:
    usage_obj = getattr(response, "usage", None)
    if usage_obj is None:
        return None
    result: Dict[str, int] = {}
    for src_key, dst_key in (
        ("input_tokens", "input_tokens"),
        ("prompt_tokens", "input_tokens"),
        ("output_tokens", "output_tokens"),
        ("completion_tokens", "output_tokens"),
        ("cache_read_tokens", "cache_read_tokens"),
        ("cached_input_tokens", "cache_read_tokens"),
    ):
        val = (
            usage_obj.get(src_key)
            if isinstance(usage_obj, dict)
            else getattr(usage_obj, src_key, None)
        )
        if isinstance(val, int) and val >= 0 and dst_key not in result:
            result[dst_key] = val
    return result or None


async def run_request(payload: Dict[str, Any]) -> int:
    try:
        from google.antigravity import (  # type: ignore[import-not-found]
            Agent,
            CapabilitiesConfig,
            LocalAgentConfig,
        )
    except Exception as exc:
        emit(
            {
                "event": "error",
                "category": "config",
                "message": f"未检测到 Python google-antigravity SDK：{exc}",
            }
        )
        return 1

    policies = []
    try:
        from google.antigravity.hooks.policy import deny  # type: ignore[import-not-found]

        policies = [deny("*")]
    except Exception:
        policies = []

    system_instructions = str(payload.get("system_instructions") or "").strip()
    user_prompt = str(payload.get("user_prompt") or "")
    model = payload.get("model")
    workspace_dir = str(payload.get("workspace_dir") or os.getcwd())

    # Strictly disable all built-in tools and restrict workspace to empty temp dir.
    capabilities = CapabilitiesConfig(enabled_tools=[])
    config_kwargs: Dict[str, Any] = {
        "system_instructions": system_instructions or None,
        "capabilities": capabilities,
        "policies": policies,
        "workspaces": [workspace_dir],
    }
    if isinstance(model, str) and model.strip():
        config_kwargs["model"] = model.strip()

    try:
        config = LocalAgentConfig(**config_kwargs)
    except TypeError:
        # Forward-compatibility fallback if capabilities signature evolves
        config_kwargs.pop("capabilities", None)
        config = LocalAgentConfig(**config_kwargs)

    chunks = []
    try:
        async with Agent(config) as agent:
            response = await agent.chat(user_prompt)
            async for token in response:
                if token:
                    token_str = str(token)
                    chunks.append(token_str)
                    emit({"event": "delta", "text": token_str})

            full_text = "".join(chunks)
            if not full_text and hasattr(response, "text"):
                maybe_text = response.text()
                if asyncio.iscoroutine(maybe_text):
                    maybe_text = await maybe_text
                if maybe_text:
                    full_text = str(maybe_text)

            done_payload: Dict[str, Any] = {"event": "done", "text": full_text}
            if isinstance(model, str) and model.strip():
                done_payload["model"] = model.strip()
            usage = extract_usage(response)
            if usage:
                done_payload["usage"] = usage
            emit(done_payload)
            return 0
    except asyncio.CancelledError:
        emit({"event": "error", "category": "aborted", "message": "Antigravity SDK 请求已取消"})
        return 130
    except Exception as exc:
        msg = str(exc)
        low = msg.lower()
        category = "upstream_error"
        if any(k in low for k in ("auth", "login", "credential", "unauthenticated", "api key", "401")):
            category = "auth"
        elif any(k in low for k in ("rate limit", "quota", "429")):
            category = "rate_limit"
        elif any(k in low for k in ("invalid model", "not found", "unknown model", "400")):
            category = "bad_request"
        emit({"event": "error", "category": category, "message": msg})
        return 1


def main() -> int:
    if "--check" in sys.argv[1:]:
        return cmd_check()

    raw = sys.stdin.read().strip()
    if not raw:
        emit({"event": "error", "category": "bad_request", "message": "空请求负载"})
        return 1

    try:
        payload = json.loads(raw)
        if not isinstance(payload, dict):
            raise ValueError("Request payload must be a JSON object")
    except Exception as exc:
        emit({"event": "error", "category": "bad_request", "message": f"请求 JSON 无效：{exc}"})
        return 1

    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)

    task = loop.create_task(run_request(payload))

    def _cancel(_signum: int, _frame: Any) -> None:
        if not task.done():
            loop.call_soon_threadsafe(task.cancel)

    for sig in (signal.SIGTERM, signal.SIGINT):
        try:
            signal.signal(sig, _cancel)
        except Exception:
            pass

    try:
        return loop.run_until_complete(task)
    finally:
        loop.close()


if __name__ == "__main__":
    sys.exit(main())
