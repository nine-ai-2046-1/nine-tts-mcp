import json
import sys

# 只輸出 tools/call 的 params 物件（畀 verify.sh 塞入 JSON-RPC body）
name = sys.argv[1]
args = json.loads(sys.argv[2]) if len(sys.argv) > 2 and sys.argv[2] else {}
print(json.dumps({"name": name, "arguments": args}, ensure_ascii=False))