"""Compatibility check for the final, serialized MCP input schema."""


def check_input_schema(name, schema):
    def walk(node, path, *, union=False, referenced=False):
        if isinstance(node, list):
            for i, child in enumerate(node):
                walk(child, f"{path}/{i}", union=union, referenced=referenced)
        elif isinstance(node, dict):
            for key, child in node.items():
                at = f"{path}/{key}"
                if key == "$ref":
                    if union or referenced or not isinstance(child, str) or not child.startswith("#/"):
                        raise ValueError(f"{at}: incompatible reference")
                    target = schema
                    for part in child[2:].split("/"):
                        field = part.replace("~1", "/").replace("~0", "~")
                        if not isinstance(target, dict) or field not in target:
                            raise ValueError(f"{at}: unresolved reference")
                        target = target[field]
                    walk(target, at, referenced=True)
                else:
                    walk(child, at, union=union or key == "anyOf", referenced=referenced)
    walk(schema, name)


def compatible_schema(schema):
    """Inline local definitions without changing argument names, validation or wire values."""
    defs = schema.get("$defs", {})

    def expand(value, chain=()):
        if isinstance(value, list):
            return [expand(v, chain) for v in value]
        if not isinstance(value, dict):
            return value
        out = {}
        if "$ref" in value:
            ref = value["$ref"]
            key = ref.removeprefix("#/$defs/")
            if key in chain or not ref.startswith("#/$defs/") or key not in defs:
                raise ValueError("Invalid or cyclic MCP reference")
            out.update(expand(defs[key], (*chain, key)))
        out.update({k: expand(v, chain) for k, v in value.items() if k not in ("$ref", "$defs")})
        return out
    return expand(schema)
