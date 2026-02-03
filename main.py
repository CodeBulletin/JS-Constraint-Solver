import json
from z3 import *

with open("paths.json") as f:
    paths = json.load(f)

# --- Z3 symbol tables ---
ints = {}
bools = {}
strings = {}

def get_string(name):
    if name not in strings:
        strings[name] = String(name)
    return strings[name]

def get_int(name):
    if name not in ints:
        ints[name] = Int(name)
    return ints[name]

def get_bool(name):
    if name not in bools:
        bools[name] = Bool(name)
    return bools[name]

def to_bool(e):
    if isinstance(e, BoolRef):
        return e
    if isinstance(e, ArithRef):
        return e != 0
    return e

def is_boolean_ir(e):
    return e["type"] in {
        "Eq", "Ne", "Lt", "Le", "Gt", "Ge",
        "And", "Or", "Not"
    }

def emit_branch_constraint(cond, taken, solver):
    """
    Emit constraints preserving JS short-circuit semantics
    """
    t = cond["type"]

    # ----- OR -----
    if t == "Or":
        l = cond["left"]
        r = cond["right"]

        if taken:
            # l OR r
            solver.add(
                Or(
                    ir_truthy_to_z3(l),
                    ir_truthy_to_z3(r)
                )
            )
        else:
            # NOT l AND NOT r
            solver.add(Not(ir_truthy_to_z3(l)))
            solver.add(Not(ir_truthy_to_z3(r)))
        return

    # ----- AND -----
    if t == "And":
        l = cond["left"]
        r = cond["right"]

        if taken:
            # l AND r
            solver.add(ir_truthy_to_z3(l))
            solver.add(ir_truthy_to_z3(r))
        else:
            # NOT (l AND r) → NOT l OR NOT r
            solver.add(
                Or(
                    Not(ir_truthy_to_z3(l)),
                    Not(ir_truthy_to_z3(r))
                )
            )
        return

    # ----- SIMPLE BOOL -----
    z = ir_truthy_to_z3(cond)
    solver.add(z if taken else Not(z))


def ir_truthy_to_z3(e):
    """
    Convert a *value expression* into a Bool using JS truthiness rules.
    """

    t = e["type"]

    # Already boolean IR → evaluate directly
    if is_boolean_ir(e):
        return ir_to_z3(e)

    # Literal booleans
    if t == "Bool":
        return BoolVal(e["value"])

    # Numbers → != 0
    if t in ("Num", "Add", "Sub", "Mul", "Div"):
        return ir_to_z3(e) != 0

    # Variables → depend on inferred type
    if t == "Var":
        name = e["name"]

        if name in bools:
            return get_bool(name)

        if name in ints:
            return get_int(name) != 0

        if name in strings:
            return Length(get_string(name)) > 0

        # Unknown → fresh boolean
        return get_bool(f"TRUTHY({name})")

    # Function calls → opaque boolean
    if t == "Call":
        return get_bool(e["name"])

    raise Exception("Unsupported truthy IR: " + t)


# --- IR → Z3 ---
def ir_to_z3(e):
    t = e["type"]

    

    if t == "Num":
        return IntVal(e["value"])

    if t == "Bool":
        return BoolVal(e["value"])

    if t == "Str":
        return StringVal(e["value"])

    if t == "Var":
        name = e["name"]

        # If variable was already typed, reuse it
        if name in ints:
            return get_int(name)
        if name in strings:
            return get_string(name)
        if name in bools:
            return get_bool(name)

        # Default: Int (will be promoted if needed)
        return get_int(name)

    if t == "Add":
        return ir_to_z3(e["left"]) + ir_to_z3(e["right"])

    if t == "Sub":
        return ir_to_z3(e["left"]) - ir_to_z3(e["right"])

    if t == "Mul":
        return ir_to_z3(e["left"]) * ir_to_z3(e["right"])

    if t == "Div":
        return ir_to_z3(e["left"]) / ir_to_z3(e["right"])

    if t == "Eq":
        l, r = e["left"], e["right"]

        # string == string
        if l["type"] == "Var" and r["type"] == "Str":
            return get_string(l["name"]) == StringVal(r["value"])

        if l["type"] == "Str" and r["type"] == "Var":
            return StringVal(l["value"]) == get_string(r["name"])

        return ir_to_z3(l) == ir_to_z3(r)


    if t == "Ne":
        return ir_to_z3(e["left"]) != ir_to_z3(e["right"])

    if t == "Lt":
        return ir_to_z3(e["left"]) < ir_to_z3(e["right"])

    if t == "Le":
        return ir_to_z3(e["left"]) <= ir_to_z3(e["right"])

    if t == "Gt":
        return ir_to_z3(e["left"]) > ir_to_z3(e["right"])

    if t == "Ge":
        return ir_to_z3(e["left"]) >= ir_to_z3(e["right"])

    if t == "And":
        return And(
            ir_truthy_to_z3(e["left"]),
            ir_truthy_to_z3(e["right"])
        )

    if t == "Or":
        return Or(
            ir_truthy_to_z3(e["left"]),
            ir_truthy_to_z3(e["right"])
        )

    if t == "Not":
        return Not(ir_truthy_to_z3(e["expr"]))



    if t == "Ite":
        return If(
            ir_to_z3(e["cond"]),
            ir_to_z3(e["then"]),
            ir_to_z3(e["else"]),
        )

    if t == "Call":
        # Opaque calls → Boolean assumptions
        return get_bool(e["name"])

    raise Exception("Unsupported IR: " + t)

# --- Solve each path ---
print("\nGenerated concrete tests:\n")

out =[]
for i, entry in enumerate(paths):
    solver = Solver()

    # Add branch constraints
    for br in entry["branches"]:
        emit_branch_constraint(br["cond"], br["taken"], solver)


    if solver.check() != sat:
        print(f"Path {i}: UNSAT")
        continue

    model = solver.model()

    inputs = {}
    assumptions = {}

    for name, sym in ints.items():
        val = model.eval(sym, model_completion=True)
        inputs[name] = val.as_long()

    for name, sym in bools.items():
        assumptions[name] = bool(model.eval(sym, model_completion=True))

    for name, sym in strings.items():
        val = model.eval(sym, model_completion=True)
        inputs[name] = val.as_string()


    print(json.dumps({
        "path": i,
        "branches": [b["id"] + (" = TAKEN" if b["taken"] else " = NOT TAKEN") for b in entry["branches"]],
        "inputs": inputs,
        "assumptions": assumptions,
    }, indent=2))

    out.append({
        "path": i,
        "branches": [b["id"] + (" = TAKEN" if b["taken"] else " = NOT TAKEN") for b in entry["branches"]],
        "inputs": inputs,
        "assumptions": assumptions,
    })

with open("concrete_tests.json", "w") as f:
    json.dump(out, f, indent=2)

