"""Short-lived, local-only approval fields. Never include form values or file contents."""
import re


def redact(command):
    return re.sub(r"""(?i)(\b(?:token|password|passwd|secret|api[_-]?key|authorization|bearer)\b["']?[\s:=]+)(?:bearer\s+)?(?:"[^"]*"|'[^']*'|\S+)""",
                  r"\1[hidden]", str(command))


def machine_operations(action, args, resolve):
    if action == "machine_pipeline":
        rows = [dict(x, action="edit") for x in args.get("atomic_edits", [])] + args.get("steps", [])
    elif action == "machine_exec_batch":
        rows = args["commands"]
    elif action == "machine_edit_batch":
        rows = args["edits"]
    elif action == "machine_exec":
        rows = [args]
    else:
        return []
    result = []
    for row in rows:
        op = row.get("action") or ("exec" if "command" in row else "edit")
        if op == "exec":
            result.append({"action": op, "cwd": str(resolve(row.get("cwd") or args.get("cwd"))),
                           "command": redact(row["command"])})
        else:
            result.append({"action": op, "path": row["path"]})
    return result
