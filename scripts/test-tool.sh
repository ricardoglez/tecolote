#!/bin/bash
# Uso: ./scripts/test-tool.sh list-prs octo tecolote-sandbox
#       ./scripts/test-tool.sh get-pr octo tecolote-sandbox 1
#       ./scripts/test-tool.sh get-pr-diff octo tecolote-sandbox 1
#       ./scripts/test-tool.sh get-commit-status octo tecolote-sandbox main
#       ./scripts/test-tool.sh submit-review octo tecolote-sandbox 1 approve
#       ./scripts/test-tool.sh submit-review octo tecolote-sandbox 1 request_changes "Fix needed"
#       ./scripts/test-tool.sh submit-review octo tecolote-sandbox 1 comment "Nice" '[{"path":"a.ts","body":"ok","line":5}]'
#       ./scripts/test-tool.sh approve-pr octo tecolote-sandbox 1
#       ./scripts/test-tool.sh reject-pr octo tecolote-sandbox 1 "Razon"
#       ./scripts/test-tool.sh comment-pr octo tecolote-sandbox 1 "Mensaje"
#       ./scripts/test-tool.sh create-pr octo tecolote-sandbox "title" "head" "base" "body"
#       ./scripts/test-tool.sh update-pr octo tecolote-sandbox 1 "Nuevo titulo" "Nuevo body" closed
#       ./scripts/test-tool.sh list-review-comments octo tecolote-sandbox 1 [review-id]
#       ./scripts/test-tool.sh reply-comment octo tecolote-sandbox 1 101 "Corregido en el último commit"

set -euo pipefail

TOOL="${1:-list-prs}"
OWNER="${2:-octo}"
REPO="${3:-tecolote-sandbox}"
PR_NUM="${4:-1}"
BODY="${5:-}"
EXTRA="${6:-}"
STATE="${7:-}"

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

cd "$PROJECT_DIR"

# Build si no existe
if [ ! -f dist/index.js ]; then
  echo "📦 Building..."
  pnpm build
fi

echo "🔧 Testing tool: $TOOL"
echo "   Owner/Repo: $OWNER/$REPO"
echo ""

case "$TOOL" in
  list-prs)
    echo '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_prs","arguments":{"owner":"'"$OWNER"'","repo":"'"$REPO"'"}}}'
    ;;
  get-pr)
    echo '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_pr","arguments":{"owner":"'"$OWNER"'","repo":"'"$REPO"'","number":'"$PR_NUM"'}}}'
    ;;
  get-pr-diff)
    echo '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_pr_diff","arguments":{"owner":"'"$OWNER"'","repo":"'"$REPO"'","number":'"$PR_NUM"'}}}'
    ;;
  get-commit-status)
    echo '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_commit_status","arguments":{"owner":"'"$OWNER"'","repo":"'"$REPO"'","ref":"'"$PR_NUM"'"}}}'
    ;;
  submit-review)
    if [ "$BODY" != "approve" ] && [ "$BODY" != "request_changes" ] && [ "$BODY" != "comment" ]; then
      echo "❌ Event must be: approve, request_changes, or comment"
      echo "Usage: $0 submit-review owner repo pr-num [approve|request_changes|comment] [body|comments-json]"
      exit 1
    fi
    event="$BODY"
    extra="${EXTRA:-}"
    if [ -z "$extra" ]; then
      args='{"owner":"'"$OWNER"'","repo":"'"$REPO"'","number":'"$PR_NUM"',"event":"'"$event"'"}'
    else
      # If extra starts with [ it's a JSON array of comments
      if echo "$extra" | grep -q '^\['; then
        args='{"owner":"'"$OWNER"'","repo":"'"$REPO"'","number":'"$PR_NUM"',"event":"'"$event"'","comments":'"$extra"'}'
      else
        args='{"owner":"'"$OWNER"'","repo":"'"$REPO"'","number":'"$PR_NUM"',"event":"'"$event"'","body":"'"$extra"'"}'
      fi
    fi
    echo '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"submit_review","arguments":'"$args"'}}'
    ;;
  approve-pr)
    echo '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"approve_pr","arguments":{"owner":"'"$OWNER"'","repo":"'"$REPO"'","number":'"$PR_NUM"'}}}'
    ;;
  reject-pr)
    if [ -n "$BODY" ]; then
      echo '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"reject_pr","arguments":{"owner":"'"$OWNER"'","repo":"'"$REPO"'","number":'"$PR_NUM"',"body":"'"$BODY"'"}}}'
    else
      echo '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"reject_pr","arguments":{"owner":"'"$OWNER"'","repo":"'"$REPO"'","number":'"$PR_NUM"'}}}'
    fi
    ;;
  comment-pr)
    echo '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"comment_pr","arguments":{"owner":"'"$OWNER"'","repo":"'"$REPO"'","number":'"$PR_NUM"',"body":"'"$BODY"'"}}}'
    ;;
  create-pr)
    title="$PR_NUM"
    head="$BODY"
    base="$EXTRA"
    echo '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"create_pr","arguments":{"owner":"'"$OWNER"'","repo":"'"$REPO"'","title":"'"$title"'","head":"'"$head"'","base":"'"$base"'"}}}'
    ;;
  update-pr)
    args='{"owner":"'"$OWNER"'","repo":"'"$REPO"'","number":'"$PR_NUM"''
    if [ -n "$BODY" ]; then
      args="$args"',"title":"'"$BODY"'"'
    fi
    if [ -n "$EXTRA" ]; then
      args="$args"',"body":"'"$EXTRA"'"'
    fi
    if [ -n "$STATE" ]; then
      args="$args"',"state":"'"$STATE"'"'
    fi
    args="$args"'}'
    echo '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"update_pr","arguments":'"$args"'}}'
    ;;
  list-review-comments)
    args='{"owner":"'"$OWNER"'","repo":"'"$REPO"'","number":'"$PR_NUM"
    if [ -n "$BODY" ]; then
      args="$args"',"review_id":'"$BODY"
    fi
    args="$args"'}'
    echo '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_review_comments","arguments":'"$args"'}}'
    ;;
  reply-comment)
    if [ -z "$BODY" ] || [ -z "$EXTRA" ]; then
      echo "❌ reply-comment needs comment_id and body"
      echo "Usage: $0 reply-comment owner repo pr-num comment-id \"reply text\""
      exit 1
    fi
    echo '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"reply_comment","arguments":{"owner":"'"$OWNER"'","repo":"'"$REPO"'","number":'"$PR_NUM"',"comment_id":'"$BODY"',"body":"'"$EXTRA"'"}}}'
    ;;
  list-tools)
    echo '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
    ;;
  *)
    echo "❌ Unknown tool: $TOOL"
    echo "Usage: $0 [list-prs|get-pr|get-pr-diff|get-commit-status|submit-review|approve-pr|reject-pr|comment-pr|create-pr|update-pr|list-review-comments|reply-comment|list-tools] [owner] [repo] [pr-number] [body] [extra] [state]"
    exit 1
    ;;
esac | GITEA_BASE_URL="${GITEA_BASE_URL:-http://gitea.example.com:3000}" \
       GITEA_TOKEN="${GITEA_TOKEN:?GITEA_TOKEN required}" \
       node dist/index.js 2>/dev/null | python3 -m json.tool 2>/dev/null || true

