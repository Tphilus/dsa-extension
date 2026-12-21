// Best-effort static heuristics for Big-O time/space — NOT a real analyzer.
// It looks at loop nesting (linear vs. halving loops), sorting calls,
// recursion, and memory allocations. The generated README says it's an
// estimate to verify.
export interface ComplexityEstimate {
  time: string
  space: string
  // Set when the result uses m, explaining what n and m mean.
  note?: string
}

// Cost = n^linear * m^m * (log n)^log, where n is the input size and m is the
// length of one element (a string, an inner list) touched by a hidden linear
// operation such as `x in word`, `s.substring(...)` or `list.index(...)`.
interface Cost {
  linear: number
  log: number
  m?: number
}

const ZERO: Cost = { linear: 0, log: 0 }

function degree(c: Cost): number {
  return c.linear + (c.m ?? 0)
}

function maxCost(a: Cost, b: Cost): Cost {
  if (degree(a) !== degree(b)) return degree(a) > degree(b) ? a : b
  if (a.linear !== b.linear) return a.linear > b.linear ? a : b
  return a.log >= b.log ? a : b
}

function addCost(a: Cost, b: Cost): Cost {
  return { linear: a.linear + b.linear, log: a.log + b.log, m: (a.m ?? 0) + (b.m ?? 0) }
}

function subCost(a: Cost, b: Cost): Cost {
  return {
    linear: Math.max(0, a.linear - b.linear),
    log: Math.max(0, a.log - b.log),
    m: Math.max(0, (a.m ?? 0) - (b.m ?? 0)),
  }
}

function formatCost(c: Cost): string {
  const factors: string[] = []
  if (c.linear === 1) factors.push('n')
  else if (c.linear > 1) factors.push(`n^${c.linear}`)
  const m = c.m ?? 0
  if (m === 1) factors.push('m')
  else if (m > 1) factors.push(`m^${m}`)
  let out = factors.join('⋅')
  if (c.log === 1) out += (out ? ' ' : '') + 'log n'
  else if (c.log > 1) out += (out ? ' ' : '') + `log^${c.log} n`
  return out ? `O(${out})` : 'O(1)'
}

// ---------- hidden linear operations ----------

// What a variable holds decides what an operation on it costs:
// hash set/map lookups are O(1), ordered ones O(log n), list scans O(n),
// and string (or unknown element) scans O(m).
type VarKind = 'hash' | 'ordered' | 'list' | 'str'

const N: Cost = { linear: 1, log: 0 }
const M: Cost = { linear: 0, log: 0, m: 1 }
const LOG: Cost = { linear: 0, log: 1 }

function collectVarKinds(code: string, python: boolean): Map<string, VarKind> {
  const kinds = new Map<string, VarKind>()
  const mark = (re: RegExp, kind: VarKind, group = 1) => {
    let m: RegExpExecArray | null
    while ((m = re.exec(code))) if (m[group] && !kinds.has(m[group])) kinds.set(m[group], kind)
  }
  if (python) {
    mark(/(?:self\.)?(\w+)\s*(?::[^=\n]+)?=\s*(?:set\(|dict\(|\{\s*\}|defaultdict|Counter|collections\.(?:defaultdict|Counter)|\{[^}\n]*[:,][^}\n]*\})/g, 'hash')
    mark(/(\w+)\s*:\s*(?:Set|set|Dict|dict|DefaultDict|Counter|FrozenSet|frozenset)\b/g, 'hash')
    mark(/(?:self\.)?(\w+)\s*(?::[^=\n]+)?=\s*(?:\[|list\(|deque\(|collections\.deque)/g, 'list')
    mark(/(\w+)\s*:\s*(?:List|list|Sequence|Deque|deque|Tuple|tuple)\b/g, 'list')
    mark(/(\w+)\s*:\s*str\b/g, 'str')
  } else {
    mark(/(?:unordered_(?:multi)?(?:map|set)|Hash(?:Map|Set)|LinkedHash(?:Map|Set)|Dictionary|HashSet|\bSet|\bMap)\s*<[^;{]*?>\s+&?(\w+)/g, 'hash')
    mark(/(\w+)\s*(?::[^=;]+)?=\s*new\s+(?:Hash|LinkedHash)?(?:Set|Map)\b/g, 'hash')
    mark(/(?:let|var|val)\s+(?:mut\s+)?(\w+)\s*(?::[^=;]+)?=\s*(?:HashMap|HashSet|mutableMapOf|mutableSetOf|hashMapOf|hashSetOf|Set\(|\[\s*:\s*\]|map\[)/g, 'hash')
    mark(/(\w+)\s*:?=\s*(?:make\(\s*map|map\[)/g, 'hash')
    mark(/(?:\bmap|\bset|multimap|multiset|TreeMap|TreeSet|BTreeMap|BTreeSet|SortedDictionary|SortedSet)\s*<[^;{]*?>\s+&?(\w+)/g, 'ordered')
    mark(/(?:vector|deque|list|List|ArrayList|LinkedList|Vec|Array|ArrayDeque)\s*<[^;{]*?>\s+&?(\w+)/g, 'list')
    mark(/\w+\s*\[\s*\]\s+(\w+)/g, 'list') // int[] a
    mark(/(\w+)\s*(?::[^=;]+)?=\s*(?:\[|new\s+Array|Array\(|make\(\s*\[\]|vec!)/g, 'list')
    mark(/(?:\bstring|\bString|\bstr|&str|StringBuilder)\s+&?(\w+)/g, 'str')
    mark(/(\w+)\s*:\s*(?:string|String|&str)\b/g, 'str')
  }
  return kinds
}

function seqCost(kind: VarKind | undefined): Cost {
  return kind === 'list' ? N : M
}

// Most expensive hidden operation on one line (Python) or at one spot (others).
function pythonLineOpCost(line: string, kinds: Map<string, VarKind>): Cost {
  let best: Cost = ZERO
  // drop the `for a in b` part of loop headers/comprehensions: that `in` iterates
  const l = line.replace(/\bfor\s+[\w\s,()\[\]]+?\s+in\b/g, 'for _ of')
  let m: RegExpExecArray | null

  const inRe = /\bin\s+(?:self\.)?(\w+)\b(?!\s*\()/g // `x in word`, `x not in seen`
  while ((m = inRe.exec(l))) {
    const kind = kinds.get(m[1])
    best = maxCost(best, kind === 'hash' ? ZERO : seqCost(kind))
  }
  const methodRe = /(?:self\.)?(\w+)(?:\[[^\]]*\])?\.(index|count|find|rfind|replace|split|startswith|endswith|strip|lower|upper|remove|insert|reverse|copy)\s*\(\s*(0?)/g
  while ((m = methodRe.exec(l))) {
    const kind = kinds.get(m[1])
    if (kind === 'hash') continue
    best = maxCost(best, seqCost(kind))
  }
  if (/\.pop\s*\(\s*0\s*\)/.test(l)) best = maxCost(best, N)
  if (/\.join\s*\(/.test(l)) best = maxCost(best, N)

  const sliceRe = /(?:self\.)?(\w+)\s*\[[^\]\[]*:[^\]\[]*\]/g // s[i:j] copies
  while ((m = sliceRe.exec(l))) best = maxCost(best, seqCost(kinds.get(m[1])))

  const aggRe = /\b(sum|max|min|list|set|tuple|any|all|reversed|Counter)\s*\(\s*(?:self\.)?(\w+)\s*\)/g
  while ((m = aggRe.exec(l))) best = maxCost(best, kinds.get(m[2]) === 'str' ? M : N)
  if (/\bsorted\s*\(/.test(l)) best = maxCost(best, { linear: 1, log: 1 })
  return best
}

const BRACE_SEQ_METHODS =
  /\.(contains|includes|indexOf|lastIndexOf|substr|substring|slice|split|replace|replaceAll|join|startsWith|endsWith|toCharArray|equals|find|count|compare|repeat|reverse|concat|containsAll|strip|trim)\s*\(/y
const BRACE_HASH_METHODS = /\.(contains|containsKey|has|count|find|insert|erase|remove|add|get|put|set)\s*\(/y
const BRACE_LIST_MUTATE = /\.(insert|erase|remove|unshift|shift|splice)\s*\(/y
const BRACE_FREE_FUNCS =
  /\b(?:std::)?(strstr|strlen|strcmp|find|count|accumulate|max_element|min_element|reverse|memcpy|memset|Arrays\.fill|Arrays\.asList|Collections\.max|Collections\.min)\s*\(/y

// Cost of a hidden operation starting at code[i] (a `.` or identifier start).
function braceOpCostAt(code: string, i: number, kinds: Map<string, VarKind>): Cost | null {
  if (code[i] === '.') {
    // `words[i].indexOf(...)` acts on one element, not on the `words` array
    const recvMatch = /(\w+)\s*((?:\[[^\]]*\]\s*)*)$/.exec(code.slice(Math.max(0, i - 60), i))
    const kind = recvMatch && !recvMatch[2] ? kinds.get(recvMatch[1]) : undefined
    const hashHit = (BRACE_HASH_METHODS.lastIndex = i, BRACE_HASH_METHODS.test(code))
    if (kind === 'hash' && hashHit) return ZERO
    if (kind === 'ordered' && hashHit) return LOG
    BRACE_LIST_MUTATE.lastIndex = i
    if (kind === 'list' && BRACE_LIST_MUTATE.test(code)) return N
    BRACE_SEQ_METHODS.lastIndex = i
    if (BRACE_SEQ_METHODS.test(code)) return seqCost(kind)
    return null
  }
  if (i > 0 && /[.>:]/.test(code[i - 1]) && !/std::$/.test(code.slice(Math.max(0, i - 5), i))) return null // a method, handled above
  BRACE_FREE_FUNCS.lastIndex = i
  const f = BRACE_FREE_FUNCS.exec(code)
  if (f) return /^str/.test(f[1]) ? M : N
  return null
}

// ---------- source cleanup ----------

// Removes comments and string/char literal contents so that braces, keywords
// and "for"/"while" inside strings or comments aren't mistaken for code.
function stripCommentsAndStrings(code: string, python: boolean): string {
  let out = ''
  let i = 0
  const n = code.length
  while (i < n) {
    const ch = code[i]
    const next = code[i + 1]
    if (!python && ch === '/' && next === '/') {
      while (i < n && code[i] !== '\n') i++
      continue
    }
    if (!python && ch === '/' && next === '*') {
      i += 2
      while (i < n && !(code[i] === '*' && code[i + 1] === '/')) {
        if (code[i] === '\n') out += '\n'
        i++
      }
      i += 2
      continue
    }
    if (python && ch === '#') {
      while (i < n && code[i] !== '\n') i++
      continue
    }
    if (python && (code.startsWith('"""', i) || code.startsWith("'''", i))) {
      const q = code.slice(i, i + 3)
      i += 3
      while (i < n && !code.startsWith(q, i)) {
        if (code[i] === '\n') out += '\n'
        i++
      }
      i += 3
      out += '""'
      continue
    }
    if (ch === '"' || ch === "'" || (!python && ch === '`')) {
      const q = ch
      i++
      while (i < n && code[i] !== q && code[i] !== '\n') {
        if (code[i] === '\\') i++
        i++
      }
      i++
      out += q + q
      continue
    }
    out += ch
    i++
  }
  return out
}

// A loop that halves/doubles its variable (binary search, bit loops) is log n.
const HALVING_PATTERN =
  /(\/=\s*2\b|>>=\s*1\b|\*=\s*2\b|<<=\s*1\b|\/\/=\s*2\b|=\s*\w+\s*(\/\/|\/)\s*2\b|=\s*\w+\s*>>\s*1\b|\bmid\b)/

function isHalvingLoop(headerAndBodyStart: string): boolean {
  return HALVING_PATTERN.test(headerAndBodyStart)
}

// ---------- competitive-programming & amortized patterns ----------

// Codeforces-style "number of test cases" variables. Complexity there is stated
// per test case (the sum of n over all tests is bounded), so the outer
// test-case loop must not multiply the cost.
const TEST_CASE_VARS = /^(t|T|tc|tt|tests?|testCases|testcases|cases|_t|nTests|numTests)$/

function readsTestCount(code: string, v: string): boolean {
  return new RegExp(
    `(>>\\s*${v}\\b|\\b${v}\\s*=\\s*(int\\s*\\(\\s*(input|sys\\.stdin\\.readline|stdin\\.readline)|\\w+\\.next(Int|Line)|Integer\\.parseInt|parseInt|readInt|readLine|scanner)|scanf\\s*\\([^)]*&${v}\\b|fmt\\.Scan\\w*\\([^)]*&${v}\\b)`,
  ).test(code)
}

function isTestCaseLoopBraces(header: string, code: string): boolean {
  let m = /^while\s*\(\s*(\w+)\s*--\s*(?:>\s*0\s*)?\)/.exec(header)
  if (m && TEST_CASE_VARS.test(m[1])) return true
  m = /^for\s*\(?[^;]*;\s*\w+\s*<=?\s*(\w+)\s*;/.exec(header)
  if (m && TEST_CASE_VARS.test(m[1]) && readsTestCount(code, m[1])) return true
  m = /^for\s+\w+\s*:=\s*0\s*;\s*\w+\s*<\s*(\w+)\s*;/.exec(header) // Go
  return !!(m && TEST_CASE_VARS.test(m[1]) && readsTestCount(code, m[1]))
}

function isTestCaseLoopPython(line: string, code: string): boolean {
  if (/^\s*for\s+\w+\s+in\s+range\s*\(\s*int\s*\(\s*(input|sys\.stdin\.readline|\w+\.readline|input_\w*)\s*\(\s*\)\s*\)\s*\)\s*:/.test(line)) return true
  let m = /^\s*for\s+\w+\s+in\s+range\s*\(\s*(\w+)\s*\)\s*:/.exec(line)
  if (m && TEST_CASE_VARS.test(m[1]) && readsTestCount(code, m[1])) return true
  m = /^\s*while\s+(\w+)\s*(?:>\s*0\s*)?:/.exec(line)
  return !!(m && TEST_CASE_VARS.test(m[1]) && new RegExp(`\\b${m[1]}\\s*-=\\s*1`).test(code))
}

// Sliding window / two pointers / monotonic stack: an inner `while` that only
// moves a pointer forward (never reset inside the outer loop) or pops a stack
// runs O(n) times in TOTAL across the outer loop, i.e. amortized O(1) per step.
// LeetCode/Codeforces editorials count these as O(n), not O(n^2).
function isAmortizedInnerWhile(cond: string, body: string, outerSegment: string): boolean {
  const popRe = /(?:\b(\w+)\s*\.\s*(?:pop|pop_back|pop_front|popleft|poll|pollLast|pollFirst|removeLast|removeFirst|shift)\s*\()/g
  let m: RegExpExecArray | null
  while ((m = popRe.exec(body))) if (new RegExp(`\\b${m[1]}\\b`).test(cond)) return true

  const vars = new Set(cond.match(/\b[A-Za-z_]\w*\b/g) || [])
  for (const v of vars) {
    if (/^(while|and|or|not|len|size|length|true|false|True|False|None|null|empty|isEmpty)$/.test(v)) continue
    const moves = new RegExp(`(\\b${v}\\s*(\\+\\+|--|[+-]=\\s*1\\b)|(\\+\\+|--)\\s*${v}\\b)`).test(body)
    if (!moves) continue
    // reset inside the outer loop (e.g. `j = i`) => truly nested, not amortized
    const reset = new RegExp(`(^|[^\\w.])${v}\\s*=(?!=)`, 'm').test(outerSegment)
    if (!reset) return true
  }
  // window shrink: `total -= nums[left]; left += 1` — the moving pointer is an
  // index used in the body even if the condition tests something else.
  for (const pm of body.matchAll(/(?:\b(\w+)\s*(?:\+\+|\+=\s*1\b)|\+\+\s*(\w+)\b)/g)) {
    const v = pm[1] || pm[2]
    if (!new RegExp(`\\[\\s*${v}\\s*\\]`).test(body)) continue
    if (!new RegExp(`(^|[^\\w.])${v}\\s*=(?!=)`, 'm').test(outerSegment)) return true
  }
  return false
}

function matchingBrace(code: string, open: number): number {
  let depth = 0
  for (let k = open; k < code.length; k++) {
    if (code[k] === '{') depth++
    else if (code[k] === '}' && --depth === 0) return k
  }
  return code.length
}

// ---------- brace languages (C/C++/Java/C#/JS/TS/Go/Rust/Kotlin/Swift/...) ----------

function loopCostBraces(code: string, kinds: Map<string, VarKind>): Cost {
  // Each open brace remembers how many loop levels it adds (0 for plain blocks).
  const braceStack: Cost[] = []
  let current: Cost = ZERO // cost of the loops enclosing the current position
  let best: Cost = ZERO
  let pending: Cost[] = [] // loop headers seen but whose body hasn't started yet
  let pendingPos: number[] = []
  const openLoopStart: number[] = [] // per open brace: start of the loop it belongs to, or -1
  let parenDepth = 0
  // Go/Rust/Swift/Kotlin-style headers (`for i := 0; i < n; i++ {`) have no
  // parentheses, so their `;` must not be read as the end of a braceless body.
  let parenlessHeader = false
  const loopRe = /\b(for|while|foreach)\b/y

  for (let i = 0; i < code.length; i++) {
    const ch = code[i]
    const wordStart = /[A-Za-z_]/.test(ch) && (i === 0 || !/[\w$]/.test(code[i - 1]))
    if (ch === '.' || wordStart) {
      const op = braceOpCostAt(code, i, kinds)
      if (op) best = maxCost(best, addCost(pending.reduce(addCost, current), op))
    }
    if (wordStart) {
      loopRe.lastIndex = i
      const m = loopRe.exec(code)
      if (m) {
        // `do { } while (x);` — a while after a closing brace + `;` isn't a new loop
        const before = code.slice(0, i).trimEnd()
        const after = code.slice(i)
        const isDoWhileTail = m[1] === 'while' && before.endsWith('}') && /^while\s*\([^{]*\)\s*;/.test(after)
        if (!isDoWhileTail) {
          const brace = code.indexOf('{', i)
          const header = code.slice(i, brace < 0 ? i + 200 : Math.min(brace, i + 200))
          const window = m[1] === 'while' ? code.slice(i, i + 220) : header
          if (!/^\s*\(/.test(code.slice(i + m[0].length))) parenlessHeader = true
          const enclosingStart = [...openLoopStart].reverse().find((p) => p >= 0) ?? pendingPos[pendingPos.length - 1] ?? -1
          const inLoop = degree(current) + current.log > 0 || pending.length > 0
          let free = false
          if (!inLoop && isTestCaseLoopBraces(header.trim(), code)) free = true
          else if (inLoop && m[1] === 'while' && brace >= 0) {
            const cond = header
            const body = code.slice(brace, matchingBrace(code, brace) + 1)
            const outerSegment = enclosingStart >= 0 ? code.slice(code.indexOf('{', enclosingStart) + 1, i) : ''
            free = isAmortizedInnerWhile(cond, body, outerSegment)
          }
          pendingPos.push(i)
          if (free) {
            pending.push(ZERO)
            i += m[0].length - 1
            continue
          }
          pending.push(isHalvingLoop(window) ? { linear: 0, log: 1 } : { linear: 1, log: 0 })
          const total = pending.reduce(addCost, current)
          best = maxCost(best, total)
        }
        i += m[0].length - 1
        continue
      }
    }
    if (ch === '(') parenDepth++
    else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1)
    else if (ch === '{') {
      const added = pending.reduce(addCost, ZERO)
      braceStack.push(added)
      openLoopStart.push(pending.length ? pendingPos[0] : -1)
      current = addCost(current, added)
      pending = []
      pendingPos = []
      parenlessHeader = false
    } else if (ch === '}') {
      const added = braceStack.pop() ?? ZERO
      current = subCost(current, added)
      openLoopStart.pop()
      pending = []
      pendingPos = []
      parenlessHeader = false
    } else if (ch === ';' && parenDepth === 0 && !parenlessHeader) {
      // braceless loop body ended (e.g. `for (...) for (...) x++;`)
      pending = []
      pendingPos = []
    }
  }
  return best
}

// ---------- Python (indentation) ----------

function loopCostPython(code: string, kinds: Map<string, VarKind>): Cost {
  const stack: { indent: number; cost: Cost; line: number }[] = []
  let best: Cost = ZERO
  const lines = code.split('\n')
  const indentOf = (l: string) => l.match(/^[ \t]*/)?.[0].replace(/\t/g, '    ').length ?? 0

  for (let li = 0; li < lines.length; li++) {
    const raw = lines[li]
    if (!raw.trim()) continue
    const indent = raw.match(/^[ \t]*/)?.[0].replace(/\t/g, '    ').length ?? 0
    while (stack.length && indent <= stack[stack.length - 1].indent) stack.pop()
    const enclosing = stack.reduce((acc, s) => addCost(acc, s.cost), ZERO)

    // comprehensions / generator expressions: each inline `for` is a loop level
    const inlineFors = (raw.match(/[[({][^\])}]*\bfor\b/g) || []).length
      ? (raw.replace(/^\s*for\b/, '').match(/\bfor\b/g) || []).length
      : 0

    const isLoopLine = /^\s*(for|while)\b.*:\s*$/.test(raw)
    let lineCost = enclosing
    if (inlineFors) lineCost = addCost(lineCost, { linear: inlineFors, log: 0 })
    if (isLoopLine) {
      const window = lines.slice(li, li + 6).join('\n')
      let cost: Cost = isHalvingLoop(window) && /^\s*while\b/.test(raw) ? { linear: 0, log: 1 } : { linear: 1, log: 0 }
      if (!stack.length && isTestCaseLoopPython(raw, code)) cost = ZERO
      else if (stack.length && /^\s*while\b/.test(raw)) {
        const body: string[] = []
        for (let j = li + 1; j < lines.length && (!lines[j].trim() || indentOf(lines[j]) > indent); j++) body.push(lines[j])
        const outer = stack[stack.length - 1].line
        if (isAmortizedInnerWhile(raw, body.join('\n'), lines.slice(outer + 1, li).join('\n'))) cost = ZERO
      }
      lineCost = addCost(lineCost, cost)
      stack.push({ indent, cost, line: li })
    }
    best = maxCost(best, addCost(lineCost, pythonLineOpCost(raw, kinds)))
  }
  return best
}

// ---------- extras: sorting, recursion ----------

const SORT_PATTERN =
  /(\bsort\s*\(|\.sort\s*\(|\bsorted\s*\(|Arrays\.sort|Collections\.sort|\.sortBy|\.sorted\s*\(|\bstable_sort\s*\(|\bheapq\.|priority_queue|PriorityQueue|\bTreeMap\b|\bTreeSet\b|\bstd::(multi)?(map|set)\b|\b(multi)?(map|set)\s*<)/

interface FunctionInfo {
  name: string
  body: string
}

// Finds function definitions and their bodies (by matching braces, or by
// indentation in Python).
function findFunctions(code: string, python: boolean): FunctionInfo[] {
  const fns: FunctionInfo[] = []
  if (python) {
    const lines = code.split('\n')
    lines.forEach((line, idx) => {
      const m = /^(\s*)def\s+(\w+)\s*\(/.exec(line)
      if (!m) return
      const indent = m[1].length
      const body: string[] = []
      for (let j = idx + 1; j < lines.length; j++) {
        const l = lines[j]
        if (l.trim() && (l.match(/^\s*/)?.[0].length ?? 0) <= indent) break
        body.push(l)
      }
      fns.push({ name: m[2], body: body.join('\n') })
    })
    return fns
  }
  const re =
    /(?:\bfunction\s+(\w+)\s*\(|\bfunc\s+(?:\([^)]*\)\s*)?(\w+)\s*\(|\bfn\s+(\w+)\s*[<(]|\bfun\s+(\w+)\s*\(|\b[\w<>,\[\]*&:]+\s+[*&]?(\w+)\s*\(|\b(\w+)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>))/g
  let m: RegExpExecArray | null
  while ((m = re.exec(code))) {
    const name = m.slice(1).find(Boolean)
    if (!name || ['if', 'for', 'while', 'switch', 'catch', 'return', 'sizeof', 'new'].includes(name)) continue
    // body = the next {...} block, provided only a parameter list sits between
    const open = code.indexOf('{', re.lastIndex)
    if (open < 0) continue
    const between = code.slice(re.lastIndex, open)
    if (/;/.test(between) || between.length > 300) continue
    let depth = 0
    let end = open
    for (; end < code.length; end++) {
      if (code[end] === '{') depth++
      else if (code[end] === '}' && --depth === 0) break
    }
    fns.push({ name, body: code.slice(open + 1, end) })
  }
  return fns
}

// Returns the most expensive recursion pattern found, or null.
function recursionCost(code: string, python: boolean): { time: Cost | 'exp'; space: Cost } | null {
  let result: { time: Cost | 'exp'; space: Cost } | null = null

  for (const { name, body } of findFunctions(code, python)) {
    const selfCalls = (body.match(new RegExp(`\\b${name}\\s*\\(`, 'g')) || []).length
    if (selfCalls === 0) continue
    const memoized = /(memo|\bdp\b|cache|lru_cache|functools|visited|seen)/i.test(code)
    const halves = /(\/\s*2\b|>>\s*1\b|\bmid\b|\/\/\s*2\b)/.test(body)
    const bodyLoops = /\b(for|while)\b/.test(body)
    let time: Cost | 'exp'
    if (selfCalls >= 2 && !memoized && !halves) time = 'exp'
    else if (halves && (selfCalls >= 2 || bodyLoops)) time = { linear: 1, log: 1 } // merge sort style
    else if (halves) time = { linear: 0, log: 1 } // recursive binary search
    else time = { linear: 1, log: 0 } // linear recursion / memoized DP / DFS
    const space: Cost = halves && selfCalls < 2 ? { linear: 0, log: 1 } : { linear: 1, log: 0 }
    if (result?.time === 'exp') continue
    if (time === 'exp' || !result || maxCost(result.time, time) !== result.time) result = { time, space }
  }
  return result
}

// ---------- space ----------

const QUADRATIC_SPACE_PATTERNS = [
  /\[\s*\[[^\]]*\]\s*\*\s*\w+\s*for\b/, // python [[0]*m for _ in range(n)]
  /\[\s*\[[^\]]*\bfor\b[^\]]*\]\s*for\b/, // python [[... for ...] for ...]
  /\bnew\s+\w+\s*\[[^\]]+\]\s*\[[^\]]*\]/, // Java/C#: new int[n][m]
  /\bvector\s*<\s*vector\s*</, // C++ vector<vector<...>>
  /\[\s*\]\s*\[\s*\]\s*\w+\s*=/, // Java int[][] dp =
  /\bArray\.from\([^)]*\)\s*\.map\([^)]*(new\s+Array|Array\(|\[\])/, // JS 2D array
]

const LINEAR_SPACE_PATTERNS = [
  /\bnew\s+\w+\s*\[\s*[^\]\s]+\s*\]/, // new Type[n]
  /\bnew\s+(Array|Map|Set|HashMap|HashSet|ArrayList|LinkedList|ArrayDeque|List|Dictionary|Stack|Queue|StringBuilder|TreeMap|TreeSet|PriorityQueue)\b/,
  /\b(std::)?(vector|deque|stack|queue|priority_queue|(unordered_)?(multi)?(map|set))\s*<[^;{]*>\s*&?\w+\b(?!\s*\(\s*\)\s*\{)/, // C++ containers (not a function's return type)
  /\[\s*[^\]]*\]\s*\*\s*\w+/, // python [0] * n
  /\b(dict|set|list|defaultdict|Counter|deque|OrderedDict)\s*\(/, // python containers
  /=\s*\[\s*\]|=\s*\{\s*\}/, // empty list/dict literal assigned to a variable
  /\bmake\s*\(\s*(\[\]|map\[)/, // Go make([]int, n) / make(map...)
  /\bVec::|\bvec!\[|HashMap::new|HashSet::new/, // Rust
  /\bmalloc\s*\(|\bcalloc\s*\(/,
  /\.append\s*\(|\.push_back\s*\(|\.push\s*\(|\.add\s*\(/,
]

function hasTestCaseLoop(code: string, python: boolean): boolean {
  if (python) return code.split('\n').some((l) => /^\s*(for|while)\b/.test(l) && isTestCaseLoopPython(l, code))
  return (code.match(/\b(for|while)\b[^{]*/g) || []).some((h) => isTestCaseLoopBraces(h.trim(), code))
}

function estimateSpace(code: string): Cost {
  // Inputs passed in as parameters (`vector<int>& nums`, `List<String> words`)
  // are not extra space, so blank out parameter lists of `name(...) {` headers.
  code = code.replace(/\(([^()]|\([^()]*\))*\)(\s*(const|throws\s+[\w.,\s]+|->\s*[^{]+))?\s*\{/g, '() {')
  if (QUADRATIC_SPACE_PATTERNS.some((p) => p.test(code))) return { linear: 2, log: 0 }
  if (LINEAR_SPACE_PATTERNS.some((p) => p.test(code))) return { linear: 1, log: 0 }
  return ZERO
}

// LeetCode convention: space complexity counts the EXTRA memory used, not the
// array/list the function returns. Drop statements that build the returned value.
function withoutReturnedOutput(code: string): string {
  const returned = new Set<string>()
  for (const m of code.matchAll(/\breturn\s+(\w+)\s*;?\s*(?:\n|$|\})/g)) returned.add(m[1])
  if (!returned.size) return code
  const segments = code.split(/(?<=[;{}\n])/)
  return segments
    .filter((seg) => {
      for (const v of returned) {
        if (new RegExp(`\\b${v}\\s*\\.\\s*(append|push_back|push|add|emplace_back|extend|insert)\\s*\\(`).test(seg)) return false
        if (new RegExp(`\\b${v}\\b`).test(seg) && (QUADRATIC_SPACE_PATTERNS.some((p) => p.test(seg)) || LINEAR_SPACE_PATTERNS.some((p) => p.test(seg)))) return false
      }
      return true
    })
    .join('')
}

// ---------- entry point ----------

export function estimateComplexity(code: string, language: string): ComplexityEstimate {
  const python = /py/i.test(language || '')
  const clean = stripCommentsAndStrings(code || '', python)

  const kinds = collectVarKinds(clean, python)
  let time = python ? loopCostPython(clean, kinds) : loopCostBraces(clean, kinds)
  const notes: string[] = []
  const fullSpace = estimateSpace(clean)
  let space = estimateSpace(withoutReturnedOutput(clean))
  if (formatCost(space) !== formatCost(fullSpace)) {
    notes.push(`space excludes the returned output (${formatCost(fullSpace)} including it)`)
  }
  if (/\b(while|for)\b/.test(clean) && hasTestCaseLoop(clean, python)) notes.push('time is per test case')

  if (SORT_PATTERN.test(clean)) time = maxCost(time, { linear: 1, log: 1 })

  const rec = recursionCost(clean, python)
  if (rec) {
    if (rec.time === 'exp') {
      return { time: 'O(2^n)', space: formatCost(maxCost(space, rec.space)), note: notes.join('; ') || undefined }
    }
    time = maxCost(time, rec.time)
    space = maxCost(space, rec.space)
  }

  const result: ComplexityEstimate = { time: formatCost(time), space: formatCost(space) }
  if (/\bm\b/.test(result.time + result.space)) notes.unshift('n = number of elements, m = length of each string/element')
  if (notes.length) result.note = notes.join('; ')
  return result
}
