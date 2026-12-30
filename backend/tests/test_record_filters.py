import tempfile
from pathlib import Path
from unittest import TestCase, mock

from gemini_bridge import native_host
from gemini_bridge.control_store import Store


class RecordFilters(TestCase):
    def test_filter_before_page_and_exact_totals(self):
        with tempfile.TemporaryDirectory() as td, mock.patch.object(native_host, "health", return_value=("test", {})):
            root = Path(td)
            store = Store(root / "control.sqlite3")
            with store.tx() as db:
                db.executemany("INSERT INTO connections(id,label) VALUES(?,?)", [("a", "Web"), ("b", "Desktop")])
                for i in range(31):
                    store.event(db, None, "a", "one", "read", "succeeded", "素材_%", est_tokens=2, chat_path="/app/A")
                for _ in range(40):
                    store.event(db, None, "b", "two", "read", "succeeded", "素材", est_tokens=5, chat_path=None)
                store.start_tool_call(db, "test", "one", "edit", cid="a", chat_path="/app/A")
            active, = store.dashboard("test")["activeCalls"]
            self.assertEqual([active[k] for k in ("connectionId", "source", "sessionPath", "projectId")],
                             ["a", "Web", "/app/A", "one"])
            def request(cursor=None, **params):
                return native_host.dispatch(dict(v=1, op="activity.list", cursor=cursor, **params), root)
            filters = dict(sessionPath="/app/A", connectionId="a", projectId="one", keyword="素材_%", recordTotals=True)
            first = request(**filters)["data"]
            self.assertEqual(first["recordTotals"], {"count": 31, "tokens": 62})
            self.assertEqual(len(first["items"]), 30)
            self.assertEqual(len(request(first["nextCursor"], **filters)["data"]["items"]), 1)
            self.assertEqual(request(sessionPath="/app/a")["data"]["items"], [])
            self.assertEqual(request()["data"]["items"][0]["source"], "Desktop")
            for bad in ({"keyword": []}, {"connectionId": True}, {"keyword": "x"*257}, {"recordTotals": 1}, {"extra": 1}):
                self.assertEqual(request(**bad)["error"]["code"], "invalid_request")
