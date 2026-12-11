from http.server import BaseHTTPRequestHandler, HTTPServer
import json


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length).decode("utf-8", "replace")
        payload = json.loads(body or "{}")
        messages = payload.get("messages") or []
        text = "\n".join(str(m.get("content", "")) for m in messages)
        if "称呼" in text or "titles" in text:
            content = "Boss\n您\n搭档\n阿智"
        else:
            content = (
                "# 我是谁\n我是 Nova。\n\n"
                "# 我的性格\n安静，嘴硬心软。\n\n"
                "# 我和你的关系\n我是你的搭档。\n\n"
                "# 我的资料\n年龄 20，身高 165，体重 50，喜欢猫。\n\n"
                "# 说话方式\n短句，先听完再回答。"
            )
        data = json.dumps({"choices": [{"message": {"content": content}}]}, ensure_ascii=False)
        raw = data.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


HTTPServer(("127.0.0.1", 18080), Handler).serve_forever()
