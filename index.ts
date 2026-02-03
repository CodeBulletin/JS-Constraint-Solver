import fs from "fs";
import parser from "@babel/parser";

/* ================= INPUT ================= */

const code = fs.readFileSync("input.ts", "utf8");
const lines = code.split(/\r?\n/);

const ast = parser.parse(code, {
  sourceType: "unambiguous",
  plugins: ["typescript", "optionalChaining"],
  errorRecovery: true,
});

const LOOP_BOUND = 2;

let branchCounter = 0;
const results: any[] = [];

/* ================= SYMBOLIC ENV ================= */

class SymEnv {
  bindings: Record<string, any>;

  constructor(parent: SymEnv | null = null) {
    this.bindings = Object.create(parent ? parent.bindings : null);
  }

  clone() {
    const e = new SymEnv();
    e.bindings = Object.create(this.bindings);
    return e;
  }

  get(name: string) {
    if (name in this.bindings) return this.bindings[name];
    const v = IR.Var(name);
    this.bindings[name] = v;
    return v;
  }

  set(name: string, value: any) {
    this.bindings[name] = value;
  }
}

/* ================= IR ================= */

const IR = {
  And: (a: any, b: any) => ({ type: "And", left: a, right: b }),
  Or: (a: any, b: any) => ({ type: "Or", left: a, right: b }),
  Not: (e: any) => ({ type: "Not", expr: e }),

  Eq: (a: any, b: any) => ({ type: "Eq", left: a, right: b }),
  Ne: (a: any, b: any) => ({ type: "Ne", left: a, right: b }),

  Lt: (a: any, b: any) => ({ type: "Lt", left: a, right: b }),
  Le: (a: any, b: any) => ({ type: "Le", left: a, right: b }),
  Gt: (a: any, b: any) => ({ type: "Gt", left: a, right: b }),
  Ge: (a: any, b: any) => ({ type: "Ge", left: a, right: b }),

  Add: (a: any, b: any) => ({ type: "Add", left: a, right: b }),
  Sub: (a: any, b: any) => ({ type: "Sub", left: a, right: b }),

  Ite: (c: any, t: any, f: any) => ({ type: "Ite", cond: c, then: t, else: f }),

  Var: (n: string) => ({ type: "Var", name: n }),
  Num: (v: number) => ({ type: "Num", value: v }),
  Str: (v: string) => ({ type: "Str", value: v }),
  Bool: (v: boolean) => ({ type: "Bool", value: v }),

  Call: (n: string) => ({ type: "Call", name: n }),

  Branch: (id: string, cond: any, taken: boolean) => ({
    type: "Branch",
    id,
    cond,
    taken,
  }),

  Return: (v: any) => ({ type: "Return", value: v }),

  Mul: (a: any, b: any) => ({ type: "Mul", left: a, right: b }),
  Div: (a: any, b: any) => ({ type: "Div", left: a, right: b }),
};

/* ================= HELPERS ================= */

function flattenOr(e: any, a: any[] = []) {
  if (e.type === "Or") {
    flattenOr(e.left, a);
    flattenOr(e.right, a);
  } else a.push(e);
  return a;
}

function flattenAnd(e: any, a: any[] = []) {
  if (e.type === "And") {
    flattenAnd(e.left, a);
    flattenAnd(e.right, a);
  } else a.push(e);
  return a;
}

function andAll(xs: any[]) {
  return xs.reduce((a, b) => IR.And(a, b));
}

/* ================= EXPRESSION → IR ================= */

function exprToIR(node: any, env: SymEnv): any {
  if (!node) return IR.Bool(true);

  if (node && typeof node === "object" && node.type && IR[node.type]) {
    return node;
  }

  switch (node.type) {
    case "Identifier":
      return env.get(node.name);
    case "NumericLiteral":
      return IR.Num(node.value);
    case "StringLiteral":
      return IR.Str(node.value);
    case "BooleanLiteral":
      return IR.Bool(node.value);
    case "NullLiteral":
      return IR.Bool(false);
    case "MemberExpression":
      return env.get(exprToName(node));
    case "UnaryExpression":
      return IR.Not(exprToIR(node.argument, env));
    case "LogicalExpression": {
      const l = exprToIR(node.left, env);
      const r = exprToIR(node.right, env);

      return node.operator === "&&" ? IR.And(l, r) : IR.Or(l, r);
    }
    case "BinaryExpression": {
      const l = exprToIR(node.left, env);
      const r = exprToIR(node.right, env);
      switch (node.operator) {
        case "==":
        case "===":
          return IR.Eq(l, r);
        case "!=":
        case "!==":
          return IR.Ne(l, r);
        case "<":
          return IR.Lt(l, r);
        case "<=":
          return IR.Le(l, r);
        case ">":
          return IR.Gt(l, r);
        case ">=":
          return IR.Ge(l, r);
        case "+":
          return IR.Add(l, r);
        case "-":
          return IR.Sub(l, r);
        case "*":
          return IR.Mul(l, r);
        case "/":
          return IR.Div(l, r);
      }
    }
    case "CallExpression":
      return IR.Call(exprToName(node));
  }
  return IR.Bool(true);
}

function expandOrBranches(cond, line, lineText, path, env, node) {
  const parts = flattenOr(cond);
  const results = [];
  const prevFalse = [];

  parts.forEach((part, i) => {
    const id = `or#${++branchCounter}-part${i + 1} @ line ${line}: ${lineText}`;

    // (!p1 && !p2 && ... && pi-1 && pi)
    const guard =
      prevFalse.length === 0 ? part : IR.And(andAll(prevFalse), part);

    results.push({
      branch: IR.Branch(id, guard, true),
      env: env.clone(),
      node: node.consequent,
    });

    prevFalse.push(IR.Not(part));
  });

  // NONE case
  const noneId = `or#${++branchCounter}-none @ line ${line}: ${lineText}`;

  results.push({
    branch: IR.Branch(noneId, andAll(prevFalse), false),
    env: env.clone(),
    node: node.alternate,
  });

  return results;
}

/* ================= NAME EXTRACTION ================= */

function exprToName(node: any): string {
  if (!node) return "unknown";
  if (node.type === "Identifier") return node.name;
  if (node.type === "NumericLiteral") return String(node.value);
  if (node.type === "StringLiteral") return JSON.stringify(node.value);
  if (node.type === "MemberExpression") {
    const b = exprToName(node.object);
    return node.computed
      ? `${b}[${exprToName(node.property)}]`
      : `${b}.${exprToName(node.property)}`;
  }
  if (node.type === "CallExpression") {
    return `${exprToName(node.callee)}(${node.arguments.map(exprToName).join(", ")})`;
  }
  return "unknown";
}

/* ================= PHI MERGE ================= */

function mergeEnvs(cond: any, t: SymEnv, f: SymEnv) {
  const m = new SymEnv();
  const keys = new Set([
    ...Object.keys(t.bindings),
    ...Object.keys(f.bindings),
  ]);
  for (const k of keys) {
    const a = t.bindings[k];
    const b = f.bindings[k];
    if (!a) m.bindings[k] = b;
    else if (!b) m.bindings[k] = a;
    else if (a == b) m.bindings[k] = a;
    else m.bindings[k] = IR.Ite(cond, a, b);
  }
  return m;
}

/* ================= EXECUTION ================= */
function walkBlock(body: any[], states: any[]) {
  let cur = states;

  for (const stmt of body) {
    const next: any[] = [];

    for (const s of cur) {
      if (s.terminal) {
        next.push(s);
        continue;
      }

      const out = walkStmt(stmt, s);

      for (const o of out) {
        next.push(o);
      }
    }

    // 🔑 MERGE STATES WITH IDENTICAL PATHS
    cur = mergeStates(next);
  }

  return cur;
}

function mergeStates(states: any[]) {
  const map = new Map<string, any>();

  for (const s of states) {
    const key = s.path.map((b) => `${b.id}:${b.taken}`).join("|");

    if (!map.has(key)) {
      map.set(key, s);
    } else {
      const prev = map.get(key);
      map.set(key, {
        path: s.path,
        env: mergeEnvs(IR.Bool(true), prev.env, s.env),
        ret: s.ret || prev.ret,
        terminal: s.terminal || prev.terminal,
      });
    }
  }

  return [...map.values()];
}

function walkStmt(node: any, state: any): any[] {
  if (!node) return [state];
  const { path, env } = state;

  if (node.type === "ReturnStatement") {
    return [
      {
        path,
        env,
        ret: IR.Return(
          node.argument ? exprToIR(node.argument, env) : IR.Bool(true),
        ),
        terminal: true,
      },
    ];
  }

  if (node.type === "VariableDeclaration") {
    const e = env.clone();
    for (const d of node.declarations) {
      e.set(d.id.name, d.init ? exprToIR(d.init, e) : IR.Var(d.id.name));
    }
    return [{ ...state, env: e }];
  }

  if (
    node.type === "ExpressionStatement" &&
    node.expression.type === "AssignmentExpression"
  ) {
    const e = env.clone();
    const lhsName = exprToName(node.expression.left);
    const rhsNode = node.expression.right;

    const oldVal = e.get(lhsName);
    let newVal;

    switch (node.expression.operator) {
      case "=":
        newVal = exprToIR(rhsNode, e);
        break;

      case "+=":
        newVal = IR.Add(oldVal, exprToIR(rhsNode, e));
        break;

      case "-=":
        newVal = IR.Sub(oldVal, exprToIR(rhsNode, e));
        break;

      default:
        throw new Error(
          "Unsupported assignment operator: " + node.expression.operator,
        );
    }

    e.set(lhsName, newVal);
    return [{ ...state, env: e }];
  }

  if (
    node.type === "ExpressionStatement" &&
    node.expression.type === "UpdateExpression"
  ) {
    const e = env.clone();
    const name = exprToName(node.expression.argument);
    const oldVal = e.get(name);

    const delta = node.expression.operator === "++" ? IR.Num(1) : IR.Num(-1);

    const newVal = IR.Add(oldVal, delta);

    e.set(name, newVal);

    // result value of x++ / ++x is ignored here unless used
    return [{ ...state, env: e }];
  }

  if (node.type === "IfStatement") {
    const cond = exprToIR(node.test, env);
    const line = node.loc?.start.line ?? "?";
    const txt = lines[line - 1]?.trim() ?? "";

    // 🔥 OR case
    if (cond.type === "Or") {
      const branches = expandOrBranches(cond, line, txt, path, env, node);
      const out = [];

      for (const b of branches) {
        out.push(
          ...walkStmt(b.node, {
            path: [...path, b.branch],
            env: b.env,
          }),
        );
      }

      return out;
    }

    // 🔹 Normal IF
    const id = `if#${++branchCounter} @ line ${line}: ${txt}`;

    return [
      ...walkStmt(node.consequent, {
        path: [...path, IR.Branch(id, cond, true)],
        env: env.clone(),
      }),
      ...walkStmt(node.alternate, {
        path: [...path, IR.Branch(id, cond, false)],
        env: env.clone(),
      }),
    ];
  }

  if (node.type === "BlockStatement") return walkBlock(node.body, [state]);

  return [state];
}

/* ================= FIND BODY ================= */

function findBody(n: any): any {
  if (!n) return null;
  if (n.type === "ExportNamedDeclaration") return findBody(n.declaration);
  if (n.type === "VariableDeclaration")
    for (const d of n.declarations) return findBody(d.init);
  if (n.type === "ArrowFunctionExpression")
    return n.body.type === "BlockStatement" ? n.body : findBody(n.body);
  if (n.type === "FunctionDeclaration") return n.body;
  return null;
}

/* ================= ENTRY ================= */

let body = null;
for (const n of ast.program.body) {
  body = findBody(n);
  if (body) break;
}
if (!body) throw new Error("No function body found");

const finals = walkBlock(body.body, [
  { path: [], env: new SymEnv(), ret: null },
]);

for (const s of finals) {
  results.push({
    branches: s.path,
    returns: s.ret,
  });
}

fs.writeFileSync("paths.json", JSON.stringify(results, null, 2));
console.log("paths.json written");
