#!/bin/bash
set -euo pipefail

LOGICAL_SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SCRIPT_DIR="$(cd -P "$(dirname "$0")" && pwd)"
export PATH="${SCRIPT_DIR}/.runtime/node/bin:${PATH}"
cd "${SCRIPT_DIR}"

if ! command -v node >/dev/null 2>&1; then
  echo "❌ 未找到 Node.js 运行时（期望位于 ${SCRIPT_DIR}/.runtime/node/bin）。" >&2
  exit 1
fi

PORT="${PORT:-3480}"
export PORT

# Preserve default local SQLite database path unless explicitly overridden by caller
DEFAULT_DB="${SCRIPT_DIR}/data/novel-harness.db"
export NOVEL_HARNESS_DB="${NOVEL_HARNESS_DB:-${DEFAULT_DB}}"

RUNTIME_DIR="${NOVEL_HARNESS_RUNTIME_DIR:-${SCRIPT_DIR}/.runtime}"
mkdir -p "${RUNTIME_DIR}"
PID_FILE="${RUNTIME_DIR}/server-${PORT}.pid"
CTL_SCRIPT="${SCRIPT_DIR}/scripts/launcher-ctl.mjs"
SERVER_ENTRY="${SCRIPT_DIR}/apps/server/dist/index.js"

echo "=================================================="
echo "  🎬 正在启动 StoryCrew · 私享剧场 (Novel Harness)"
echo "  引擎底座：DeepSeek Harness (@deepseek-ai/cordis)"
echo "=================================================="

open_browser_url() {
  local target_url="$1"
  if [ "${NOVEL_HARNESS_NO_OPEN:-0}" = "1" ]; then
    return 0
  fi
  if [ -n "${NOVEL_HARNESS_OPEN_CMD:-}" ]; then
    "${NOVEL_HARNESS_OPEN_CMD}" "${target_url}"
  else
    open "${target_url}"
  fi
}

# 1. Freshness check & reliable build refresh
NEED_BUILD=0
if [ "${NOVEL_HARNESS_FORCE_BUILD:-0}" = "1" ]; then
  NEED_BUILD=1
  echo "检测到强制构建标志，正在重新构建..."
elif [ "${NOVEL_HARNESS_SKIP_BUILD:-0}" != "1" ]; then
  set +e
  BUILD_CHECK_OUT="$(node "${CTL_SCRIPT}" needs-build "${SCRIPT_DIR}" 2>&1)"
  BUILD_CHECK_CODE=$?
  set -e
  if [ "${BUILD_CHECK_CODE}" -eq 10 ]; then
    NEED_BUILD=1
    echo "检测到源码更新或构建产物缺失（${BUILD_CHECK_OUT}），正在刷新构建..."
  elif [ "${BUILD_CHECK_CODE}" -ne 0 ]; then
    echo "❌ 构建新鲜度检查失败：${BUILD_CHECK_OUT}" >&2
    exit 1
  fi
fi

if [ "${NEED_BUILD}" -eq 1 ]; then
  BUILD_CMD="${NOVEL_HARNESS_BUILD_CMD:-npm run build}"
  if ! /bin/bash -c "${BUILD_CMD}"; then
    echo "❌ 构建失败！已阻止启动过期旧版产物，请检查上方编译错误。" >&2
    exit 1
  fi
  echo "✅ 构建产物已刷新。"
fi

if [ ! -f "${SERVER_ENTRY}" ] || [ ! -f "${SCRIPT_DIR}/apps/web/dist/index.html" ]; then
  echo "❌ 缺少必需的服务端或前端构建产物（${SERVER_ENTRY} / apps/web/dist/index.html）。" >&2
  exit 1
fi

EXPECTED_FP="$(node "${CTL_SCRIPT}" fingerprint "${SCRIPT_DIR}")"

# 2. Port & running instance verification (never impersonate stale/foreign processes or kill unrelated processes)
run_probe() {
  PROBE_STATE=""
  PROBE_PID=""
  PROBE_REASON=""
  local out
  out="$(node "${CTL_SCRIPT}" probe-port "${SCRIPT_DIR}" "${PORT}" "${NOVEL_HARNESS_DB}" --kv)"
  while IFS='=' read -r k v; do
    case "${k}" in
      PROBE_STATE) PROBE_STATE="${v}" ;;
      PROBE_PID) PROBE_PID="${v}" ;;
      PROBE_REASON) PROBE_REASON="${v}" ;;
    esac
  done <<< "${out}"
}

run_probe

if [ "${PROBE_STATE}" = "same_version" ]; then
  echo "✅ 最新版本 StoryCrew 已在 http://127.0.0.1:${PORT} 运行中（PID: ${PROBE_PID}，指纹: ${EXPECTED_FP}），直接打开。"
  open_browser_url "http://127.0.0.1:${PORT}"
  exit 0
fi

if [ "${PROBE_STATE}" = "different_db" ]; then
  echo "❌ 端口 ${PORT} 已运行本目录的其他书库实例（PID: ${PROBE_PID:-未知}，${PROBE_REASON}）。" >&2
  echo "   为保护用户当前打开的书库，已拒绝终止或复用该实例；请使用其他端口启动（例如 PORT=3481 ./启动私享剧场.command）。" >&2
  exit 1
fi

if [ "${PROBE_STATE}" = "foreign_process" ]; then
  echo "❌ 端口 ${PORT} 已被其他程序占用（原因: ${PROBE_REASON}），已拒绝冒充打开或终止无关进程。" >&2
  echo "   请关闭占用进程，或使用 PORT=3481 ./启动私享剧场.command 启动。" >&2
  exit 1
fi

if [ "${PROBE_STATE}" = "stale_storycrew" ]; then
  if ! [[ "${PROBE_PID}" =~ ^[0-9]+$ ]] || [ "${PROBE_PID}" -le 1 ]; then
    echo "❌ 端口 ${PORT} 检测到版本不匹配的旧实例，但 PID 无效（${PROBE_PID}），已拒绝终止操作。" >&2
    exit 1
  fi

  OLD_CMD="$(ps -p "${PROBE_PID}" -o command= 2>/dev/null || true)"
  if [[ "${OLD_CMD}" != *"${SCRIPT_DIR}/apps/server/dist/index.js"* && "${OLD_CMD}" != *"${LOGICAL_SCRIPT_DIR}/apps/server/dist/index.js"* ]]; then
    echo "❌ 端口 ${PORT} 上的 PID ${PROBE_PID} 命令校验未通过（实际命令: ${OLD_CMD:-未知}），已拒绝误杀无关进程。" >&2
    exit 1
  fi

  echo "检测到本目录旧版 StoryCrew 实例（PID: ${PROBE_PID}, ${PROBE_REASON}），正在优雅停止后重启最新版..."
  kill -TERM "${PROBE_PID}" 2>/dev/null || true

  STOPPED=0
  for _ in $(seq 1 40); do
    sleep 0.2
    run_probe
    if [ "${PROBE_STATE}" = "free" ] && ! kill -0 "${PROBE_PID}" 2>/dev/null; then
      STOPPED=1
      break
    fi
  done

  if [ "${STOPPED}" -ne 1 ]; then
    echo "❌ 旧版实例（PID: ${PROBE_PID}）未能及时释放端口 ${PORT}，请手动检查后再试。" >&2
    exit 1
  fi
fi

# 3. Start current build and verify exact PID + buildFingerprint before opening browser
node "${SERVER_ENTRY}" &
CHILD_PID=$!
echo "${CHILD_PID}" > "${PID_FILE}"

cleanup_child() {
  rm -f "${PID_FILE}"
  if kill -0 "${CHILD_PID}" 2>/dev/null; then
    kill -TERM "${CHILD_PID}" 2>/dev/null || true
    wait "${CHILD_PID}" 2>/dev/null || true
  fi
}

trap 'cleanup_child; exit 130' INT
trap 'cleanup_child; exit 143' TERM

WAIT_TIMEOUT_MS="${NOVEL_HARNESS_READY_TIMEOUT_MS:-15000}"
if ! node "${CTL_SCRIPT}" wait-ready "${SCRIPT_DIR}" "${PORT}" "${CHILD_PID}" "${EXPECTED_FP}" "${WAIT_TIMEOUT_MS}"; then
  echo "❌ 服务启动超时或进程提前退出，未打开浏览器。" >&2
  cleanup_child
  exit 1
fi

open_browser_url "http://127.0.0.1:${PORT}"

set +e
wait "${CHILD_PID}"
EXIT_CODE=$?
set -e
rm -f "${PID_FILE}"
exit "${EXIT_CODE}"
