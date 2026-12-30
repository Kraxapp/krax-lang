import { tokenizeLua, type LuaToken, type LuaTokType } from './lua-lexer.ts'

export type LuaExpr =
  | { kind: 'nil'; line: number }
  | { kind: 'bool'; value: boolean; line: number }
  | { kind: 'num'; value: number; isFloat: boolean; line: number }
  | { kind: 'str'; value: string; line: number }
  | { kind: 'var'; name: string; line: number }
  | { kind: 'array'; items: LuaExpr[]; line: number }
  | { kind: 'table'; entries: Array<{ key: string; value: LuaExpr }>; line: number }
  | { kind: 'index'; target: LuaExpr; index: LuaExpr; line: number }
  | { kind: 'member'; target: LuaExpr; field: string; line: number }
  | { kind: 'unary'; op: '-' | 'not' | '#' | '~'; arg: LuaExpr; line: number }
  | { kind: 'binary'; op: string; left: LuaExpr; right: LuaExpr; line: number }
  | { kind: 'call'; callee: LuaExpr; args: LuaExpr[]; line: number }

export type LuaStmt =
  | { kind: 'local'; names: string[]; values: LuaExpr[]; line: number }
  | { kind: 'assign'; targets: LuaExpr[]; values: LuaExpr[]; line: number }
  | { kind: 'expr'; expr: LuaExpr; line: number }
  | { kind: 'if'; branches: Array<{ cond: LuaExpr; body: LuaStmt[] }>; elseBody: LuaStmt[] | null; line: number }
  | { kind: 'while'; cond: LuaExpr; body: LuaStmt[]; line: number }
  | { kind: 'repeat'; body: LuaStmt[]; cond: LuaExpr; line: number }
  | { kind: 'for_num'; varName: string; start: LuaExpr; stop: LuaExpr; step: LuaExpr | null; body: LuaStmt[]; line: number }
  | { kind: 'do'; body: LuaStmt[]; line: number }
  | { kind: 'break'; line: number }
  | { kind: 'return'; values: LuaExpr[]; line: number }
  | { kind: 'fn_decl'; name: string; isLocal: boolean; params: string[]; body: LuaStmt[]; line: number }

export class ParseError extends Error {
  constructor(message: string) {
    super(message)
  }
}

export class LuaParser {
  private pos = 0
  private readonly tokens: LuaToken[]

  constructor(tokens: LuaToken[]) {
    this.tokens = tokens
  }

  private peek(offset = 0): LuaToken {
    return this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)]
  }

  private next(): LuaToken {
    const t = this.peek()
    if (this.pos < this.tokens.length - 1) this.pos++
    return t
  }

  private match(type: LuaTokType, val?: string): boolean {
    const t = this.peek()
    if (t.type !== type) return false
    if (val !== undefined && t.val !== val) return false
    this.pos++
    return true
  }

  private expect(type: LuaTokType, val: string, label?: string): LuaToken {
    const t = this.peek()
    if (t.type !== type || t.val !== val) {
      throw new ParseError(`Строка ${t.line}:${t.col}: ожидался '${label ?? val}', встречен '${t.val || 'конец файла'}'`)
    }
    return this.next()
  }

  private expectId(context: string): LuaToken {
    const t = this.peek()
    if (t.type !== 'id') {
      throw new ParseError(`Строка ${t.line}:${t.col}: ожидался идентификатор (${context}), встречен '${t.val || 'конец файла'}'`)
    }
    return this.next()
  }

  private expectFieldName(): LuaToken {
    const t = this.peek()
    if (t.type === 'id' || (t.type === 'kw' && t.val === 'repeat')) {
      return this.next()
    }
    throw new ParseError(`Строка ${t.line}:${t.col}: ожидалось имя поля, встречено '${t.val || 'конец файла'}'`)
  }

  private readonly timers = new Map<string,{seconds:number;line:number}>()
  private readonly done = new Map<string,LuaStmt[]>()

  // Compile fixed-duration timers into ordinary globals and hooks on KBC1.
  private expandTimers(stmts:LuaStmt[]){
    if(!this.timers.size&&!this.done.size)return
    for(const name of this.done.keys()){
      if(!this.timers.has(name))throw new ParseError('Не найден таймер '+name)
    }
    const ticks:LuaStmt[]=[]
    for(const [name,{seconds,line}] of this.timers){
      const prefix='__timer_'+name+'_'
      if(this.tokens.some(t=>t.type==='id'&&t.val.startsWith(prefix)))
        throw new ParseError('Строка '+line+': занято внутреннее имя '+prefix)
      const ms=seconds*1000
      const left=prefix+'left',last=prefix+'last',run=prefix+'running'
      const part=(source:string)=>{
        const lex=tokenizeLua(source)
        return new LuaParser(lex.tokens.map(t=>({...t,line}))).parseProgram()
      }
      stmts.unshift(...part(`
        local ${left} = ${ms}
        local ${run} = false
        local ${last} = 0
        local ${prefix}time = ${seconds}
        local ${prefix}percent = 0
        function ${name}.toggle()
          if ${left} <= 0 then
            ${left} = ${ms}
            ${prefix}time = ${seconds}
            ${prefix}percent = 0
          end
          ${last} = sys.millis()
          ${run} = not ${run}
        end
      `))
      const code=part(`
        if ${run} then
          local ${prefix}now = sys.millis()
          ${left} = math.max(0, ${left} - (${prefix}now - ${last}))
          ${last} = ${prefix}now
          ${prefix}time = math.floor((${left} + 999) / 1000)
          ${prefix}percent = 100 - math.floor(${left} / ${ms} * 100)
          if ${left} <= 0 then ${run} = false end
        end
      `)
      const outer=code[0]
      if(outer.kind==='if'){
        const finish=outer.branches[0].body.at(-1)
        if(finish?.kind==='if')finish.branches[0].body.push(...this.done.get(name)??[])
      }
      ticks.push(...code)
    }
    const hook=stmts.find(s=>s.kind==='fn_decl'&&s.name==='on_tick')
    if(hook?.kind==='fn_decl')hook.body.unshift(...ticks)
    else stmts.push({kind:'fn_decl',name:'on_tick',isLocal:false,params:[],line:ticks[0].line,body:ticks})
  }

  parseProgram(): LuaStmt[] {
    const stmts = this.parseBlock(new Set(['eof']))
    if (this.peek().type !== 'eof') {
      const t = this.peek()
      throw new ParseError(`Строка ${t.line}:${t.col}: неожиданное ключевое слово '${t.val}'`)
    }
    this.expandTimers(stmts)
    return stmts
  }

  private parseBlock(stopKeywords: Set<string>): LuaStmt[] {
    const out: LuaStmt[] = []
    const keys = new Map<string,number>()
    const branches: {cond:LuaExpr; body:LuaStmt[]}[] = []
    while (true) {
      while (this.match('op', ';')) {
        // skip empty semicolons
      }
      const t = this.peek()
      if (t.type === 'eof' || (t.type === 'kw' && stopKeywords.has(t.val))) break
      if (stopKeywords.has('eof') && t.type === 'id') {
        const next = this.peek(1)
        if (t.val === 'draw' && next.line > t.line && !['(', '=', '.', '[', ','].includes(next.val)) {
          this.next()
          const body = this.parseBlock(new Set(['end']))
          this.expect('kw','end')
          out.push({kind:'fn_decl', name:'on_draw', params:[], isLocal:false, body, line:t.line})
          continue
        }
        if (t.val === 'when' && next.type === 'id') {
          this.next()
          this.next()
          const line = t.line
          if(this.match('op','.')){
            const event=this.expectId('done')
            if(event.val!=='done'||this.done.has(next.val))
              throw new ParseError('Строка '+line+': проверьте событие таймера .done')
            this.done.set(next.val,this.parseBlock(new Set(['end'])))
            this.expect('kw','end')
            continue
          }
          const key = next.val === 'enter' ? 'select' : next.val
          if (!['up','down','right','left','select','back','char','action'].includes(key))
            throw new ParseError('Строка '+line+': неизвестное действие '+key)
          if (keys.has(key)) throw new ParseError('Строки '+keys.get(key)+' и '+line+': повтор when '+key)
          keys.set(key,line)
          const body = this.parseBlock(new Set(['end']))
          this.expect('kw','end')
          const cond:LuaExpr = {kind:'binary',op:'==',line,
            left:{kind:'member',target:{kind:'var',name:'action',line},field:'kind',line},
            right:{kind:'str',value:key,line}}
          const ignoreHold:LuaExpr = {kind:'unary',op:'not',line,
            arg:{kind:'member',target:{kind:'var',name:'action',line},field:'repeat',line}}
          branches.push({cond:key==='select'?{kind:'binary',op:'and',left:cond,right:ignoreHold,line}:cond,body})
          continue
        }
      }
      const stmt=this.parseStmt()
      if(stopKeywords.has('eof') && (stmt.kind==='assign'||stmt.kind==='local')){
        const value=stmt.values[0]
        if(value?.kind==='call'&&value.callee.kind==='var'&&value.callee.name==='countdown'
           && !this.tokens.some((v,i)=>v.val==='countdown'&&this.tokens[i-1]?.val==='function')){
          const name=stmt.kind==='local'?stmt.names[0]:stmt.targets[0]?.kind==='var'?stmt.targets[0].name:''
          const seconds=value.args[0]
          if(!name||this.timers.has(name)||seconds?.kind!=='num'||!Number.isInteger(seconds.value)
            ||seconds.value<1||seconds.value>86400||value.args.length!==1||stmt.values.length!==1
            ||(stmt.kind==='local'?stmt.names:stmt.targets).length!==1)
            throw new ParseError('Строка '+stmt.line+': укажите один таймер и целое число секунд от 1 до 86400')
          this.timers.set(name,{seconds:seconds.value,line:stmt.line})
          continue
        }
      }
      out.push(stmt)
    }
    if (branches.length) {
      const line = branches[0].cond.line
      out.push({kind:'fn_decl', name:'on_action', params:['ctx','action'], isLocal:false,
        body:[{kind:'if',branches,elseBody:null,line}],line})
    }
    return out
  }

  private parseStmt(): LuaStmt {
    const t = this.peek()
    if (t.type === 'kw') {
      switch (t.val) {
        case 'local': return this.parseLocal()
        case 'function': return this.parseFuncDecl(false)
        case 'if': return this.parseIf()
        case 'while': return this.parseWhile()
        case 'repeat': return this.parseRepeat()
        case 'for': return this.parseFor()
        case 'do': {
          this.next()
          const body = this.parseBlock(new Set(['end']))
          this.expect('kw', 'end')
          return { kind: 'do', body, line: t.line }
        }
        case 'break': {
          this.next()
          return { kind: 'break', line: t.line }
        }
        case 'return': {
          this.next()
          const next = this.peek()
          const values: LuaExpr[] = []
          if (
            next.type !== 'eof' &&
            !(next.type === 'op' && next.val === ';') &&
            !(next.type === 'kw' && ['end', 'else', 'elseif', 'until'].includes(next.val))
          ) {
            values.push(this.parseExpr())
            while (this.match('op', ',')) values.push(this.parseExpr())
          }
          return { kind: 'return', values, line: t.line }
        }
        case 'elseif':
        case 'else':
        case 'end':
        case 'until':
          throw new ParseError(`Строка ${t.line}:${t.col}: лишнее ключевое слово '${t.val}'`)
      }
    }

    // Assignment or Call statement
    const first = this.parseSuffixedExpr()
    if (first.kind === 'var' && ['+','-','*','/'].includes(this.peek().val) && this.peek(1).val === '=') {
      const op = this.next().val
      this.next()
      return {kind:'assign', targets:[first],line:t.line,
        values:[{kind:'binary',op,left:first,right:this.parseExpr(),line:t.line}]}
    }
    if (
      (first.kind === 'index' || first.kind === 'member') &&
      ['+','-','*','/'].includes(this.peek().val) &&
      this.peek(1).val === '='
    ) {
      const op = this.peek().val
      throw new ParseError(
        `Строка ${t.line}:${t.col}: составное присваивание '${op}=' поддерживается только для обычных переменных (используйте полную форму x = x ${op} v)`,
      )
    }
    if (this.peek().type === 'op' && (this.peek().val === '=' || this.peek().val === ',')) {
      const targets: LuaExpr[] = [first]
      while (this.match('op', ',')) {
        targets.push(this.parseSuffixedExpr())
      }
      for (const target of targets) {
        if (target.kind !== 'var' && target.kind !== 'index' && target.kind !== 'member') {
          throw new ParseError(`Строка ${t.line}: некорректная левая часть присваивания`)
        }
      }
      this.expect('op', '=')
      const values: LuaExpr[] = [this.parseExpr()]
      while (this.match('op', ',')) values.push(this.parseExpr())
      return { kind: 'assign', targets, values, line: t.line }
    }

    if (first.kind !== 'call') {
      throw new ParseError(`Строка ${t.line}:${t.col}: выражение не является присваиванием или вызовом функции`)
    }
    return { kind: 'expr', expr: first, line: t.line }
  }

  private parseLocal(): LuaStmt {
    const t = this.next()
    if (this.peek().type === 'kw' && this.peek().val === 'function') {
      return this.parseFuncDecl(true)
    }
    const names = [this.expectId('имя локальной переменной').val]
    while (this.match('op', ',')) {
      names.push(this.expectId('имя локальной переменной').val)
    }
    const values: LuaExpr[] = []
    if (this.match('op', '=')) {
      values.push(this.parseExpr())
      while (this.match('op', ',')) values.push(this.parseExpr())
    }
    return { kind: 'local', names, values, line: t.line }
  }

  private parseFuncDecl(isLocal: boolean): LuaStmt {
    const t = this.next() // 'function'
    const nameParts = [this.expectId('имя функции').val]
    while (this.match('op', '.')) {
      nameParts.push(this.expectId('имя метода').val)
    }
    this.expect('op', '(')
    const params: string[] = []
    if (!this.match('op', ')')) {
      params.push(this.expectId('параметр функции').val)
      while (this.match('op', ',')) {
        params.push(this.expectId('параметр функции').val)
      }
      this.expect('op', ')')
    }
    const body = this.parseBlock(new Set(['end']))
    this.expect('kw', 'end')
    return { kind: 'fn_decl', name: nameParts.join('.'), isLocal, params, body, line: t.line }
  }

  private parseIf(): LuaStmt {
    const t = this.next()
    const branches: Array<{ cond: LuaExpr; body: LuaStmt[] }> = []
    const cond = this.parseExpr()
    this.expect('kw', 'then')
    const body = this.parseBlock(new Set(['elseif', 'else', 'end']))
    branches.push({ cond, body })

    while (this.match('kw', 'elseif')) {
      const eCond = this.parseExpr()
      this.expect('kw', 'then')
      const eBody = this.parseBlock(new Set(['elseif', 'else', 'end']))
      branches.push({ cond: eCond, body: eBody })
    }
    let elseBody: LuaStmt[] | null = null
    if (this.match('kw', 'else')) {
      elseBody = this.parseBlock(new Set(['end']))
    }
    this.expect('kw', 'end')
    return { kind: 'if', branches, elseBody, line: t.line }
  }

  private parseWhile(): LuaStmt {
    const t = this.next()
    const cond = this.parseExpr()
    this.expect('kw', 'do')
    const body = this.parseBlock(new Set(['end']))
    this.expect('kw', 'end')
    return { kind: 'while', cond, body, line: t.line }
  }

  private parseRepeat(): LuaStmt {
    const t = this.next()
    const body = this.parseBlock(new Set(['until']))
    this.expect('kw', 'until')
    const cond = this.parseExpr()
    return { kind: 'repeat', body, cond, line: t.line }
  }

  private parseFor(): LuaStmt {
    const t = this.next()
    const firstVar = this.expectId('переменная цикла for').val
    if (this.peek().type === 'kw' && this.peek().val === 'in' || this.peek().val === ',') {
      throw new ParseError(`Строка ${t.line}: в KraxVM поддерживается числовой цикл 'for i = start, stop[, step] do ... end'`)
    }
    this.expect('op', '=')
    const start = this.parseExpr()
    this.expect('op', ',')
    const stop = this.parseExpr()
    let step: LuaExpr | null = null
    if (this.match('op', ',')) {
      step = this.parseExpr()
    }
    this.expect('kw', 'do')
    const body = this.parseBlock(new Set(['end']))
    this.expect('kw', 'end')
    return { kind: 'for_num', varName: firstVar, start, stop, step, body, line: t.line }
  }

  private parseExpr(): LuaExpr {
    return this.parseOr()
  }

  private parseOr(): LuaExpr {
    let expr = this.parseAnd()
    while (this.match('kw', 'or')) {
      const right = this.parseAnd()
      expr = { kind: 'binary', op: 'or', left: expr, right, line: expr.line }
    }
    return expr
  }

  private parseAnd(): LuaExpr {
    let expr = this.parseCmp()
    while (this.match('kw', 'and')) {
      const right = this.parseCmp()
      expr = { kind: 'binary', op: 'and', left: expr, right, line: expr.line }
    }
    return expr
  }

  private parseCmp(): LuaExpr {
    let expr = this.parseBor()
    while (this.peek().type === 'op' && ['==', '~=', '<', '<=', '>', '>='].includes(this.peek().val)) {
      const op = this.next().val
      const right = this.parseBor()
      expr = { kind: 'binary', op, left: expr, right, line: expr.line }
    }
    return expr
  }

  private parseBor(): LuaExpr {
    let expr = this.parseBxor()
    while (this.match('op', '|')) {
      const right = this.parseBxor()
      expr = { kind: 'binary', op: '|', left: expr, right, line: expr.line }
    }
    return expr
  }

  private parseBxor(): LuaExpr {
    let expr = this.parseBand()
    while (this.match('op', '^')) {
      const right = this.parseBand()
      expr = { kind: 'binary', op: '^', left: expr, right, line: expr.line }
    }
    return expr
  }

  private parseBand(): LuaExpr {
    let expr = this.parseShift()
    while (this.match('op', '&')) {
      const right = this.parseShift()
      expr = { kind: 'binary', op: '&', left: expr, right, line: expr.line }
    }
    return expr
  }

  private parseShift(): LuaExpr {
    let expr = this.parseConcat()
    while (this.peek().type === 'op' && (this.peek().val === '<<' || this.peek().val === '>>')) {
      const op = this.next().val
      const right = this.parseConcat()
      expr = { kind: 'binary', op, left: expr, right, line: expr.line }
    }
    return expr
  }

  private parseConcat(): LuaExpr {
    const left = this.parseAdd()
    if (this.match('op', '..')) {
      const right = this.parseConcat()
      return { kind: 'binary', op: '..', left, right, line: left.line }
    }
    return left
  }

  private parseAdd(): LuaExpr {
    let expr = this.parseMul()
    while (this.peek().type === 'op' && (this.peek().val === '+' || this.peek().val === '-')) {
      const op = this.next().val
      const right = this.parseMul()
      expr = { kind: 'binary', op, left: expr, right, line: expr.line }
    }
    return expr
  }

  private parseMul(): LuaExpr {
    let expr = this.parseUnary()
    while (this.peek().type === 'op' && ['*', '/', '%', '//'].includes(this.peek().val)) {
      const op = this.next().val
      const right = this.parseUnary()
      expr = { kind: 'binary', op, left: expr, right, line: expr.line }
    }
    return expr
  }

  private parseUnary(): LuaExpr {
    const t = this.peek()
    if (t.type === 'kw' && t.val === 'not') {
      this.next()
      return { kind: 'unary', op: 'not', arg: this.parseUnary(), line: t.line }
    }
    if (t.type === 'op' && (t.val === '-' || t.val === '#' || t.val === '~')) {
      this.next()
      return { kind: 'unary', op: t.val, arg: this.parseUnary(), line: t.line }
    }
    return this.parseSuffixedExpr()
  }

  private parseSuffixedExpr(): LuaExpr {
    let expr = this.parsePrimary()
    while (true) {
      if (this.match('op', '.')) {
        const field = this.expectFieldName().val
        expr = { kind: 'member', target: expr, field, line: expr.line }
      } else if (this.match('op', '[')) {
        const index = this.parseExpr()
        this.expect('op', ']')
        expr = { kind: 'index', target: expr, index, line: expr.line }
      } else if (this.match('op', '(')) {
        const args: LuaExpr[] = []
        if (!this.match('op', ')')) {
          args.push(this.parseExpr())
          while (this.match('op', ',')) args.push(this.parseExpr())
          this.expect('op', ')')
        }
        expr = { kind: 'call', callee: expr, args, line: expr.line }
      } else {
        break
      }
    }
    return expr
  }

  private parsePrimary(): LuaExpr {
    const t = this.peek()
    if (t.type === 'kw') {
      if (t.val === 'nil') { this.next(); return { kind: 'nil', line: t.line } }
      if (t.val === 'true') { this.next(); return { kind: 'bool', value: true, line: t.line } }
      if (t.val === 'false') { this.next(); return { kind: 'bool', value: false, line: t.line } }
      if (t.val === 'function') {
        throw new ParseError(`Строка ${t.line}: анонимные замыкания не поддерживаются в KraxVM v1; используйте именованные функции`)
      }
    }
    if (t.type === 'num') {
      this.next()
      return { kind: 'num', value: t.numVal ?? 0, isFloat: Boolean(t.isFloat), line: t.line }
    }
    if (t.type === 'str') {
      this.next()
      return { kind: 'str', value: t.val, line: t.line }
    }
    if (t.type === 'id') {
      this.next()
      return { kind: 'var', name: t.val, line: t.line }
    }
    if (this.match('op', '(')) {
      const inner = this.parseExpr()
      this.expect('op', ')')
      return inner
    }
    if (this.match('op', '{')) {
      return this.parseTableLiteral(t.line)
    }
    throw new ParseError(`Строка ${t.line}:${t.col}: ожидалось выражение, встречено '${t.val || 'конец файла'}'`)
  }

  private parseTableLiteral(line: number): LuaExpr {
    if (this.match('op', '}')) {
      return { kind: 'array', items: [], line }
    }
    const items: LuaExpr[] = []
    const entries: Array<{ key: string; value: LuaExpr }> = []
    let mode: 'array' | 'table' | null = null

    while (true) {
      if (this.peek().type === 'op' && this.peek().val === '}') break
      if (this.peek().type === 'id' && this.peek(1).type === 'op' && this.peek(1).val === '=') {
        if (mode === 'array') {
          throw new ParseError(`Строка ${this.peek().line}: нельзя смешивать массив и ключи-поля в одном литерале`)
        }
        mode = 'table'
        const key = this.next().val
        this.next() // '='
        const value = this.parseExpr()
        entries.push({ key, value })
      } else {
        if (mode === 'table') {
          throw new ParseError(`Строка ${this.peek().line}: нельзя смешивать ключи-поля и позиционные элементы`)
        }
        mode = 'array'
        items.push(this.parseExpr())
      }
      if (!this.match('op', ',') && !this.match('op', ';')) break
    }
    this.expect('op', '}')
    if (mode === 'table') return { kind: 'table', entries, line }
    return { kind: 'array', items, line }
  }
}

// Collect unqualified global function names actually called in the AST (ignoring shadowed locals).
export function collectCalledGlobals(stmts: LuaStmt[]): Set<string> {
  const called = new Set<string>()
  const scopes: Set<string>[] = [new Set()]

  const isShadowed = (name: string) => {
    for (let i = scopes.length - 1; i >= 0; i--) {
      if (scopes[i].has(name)) return true
    }
    return false
  }

  const walkExpr = (expr: LuaExpr) => {
    switch (expr.kind) {
      case 'array':
        for (const item of expr.items) walkExpr(item)
        break
      case 'table':
        for (const entry of expr.entries) walkExpr(entry.value)
        break
      case 'index':
        walkExpr(expr.target)
        walkExpr(expr.index)
        break
      case 'member':
        walkExpr(expr.target)
        break
      case 'unary':
        walkExpr(expr.arg)
        break
      case 'binary':
        walkExpr(expr.left)
        walkExpr(expr.right)
        break
      case 'call':
        if (expr.callee.kind === 'var' && !isShadowed(expr.callee.name)) {
          called.add(expr.callee.name)
        } else {
          walkExpr(expr.callee)
        }
        for (const arg of expr.args) walkExpr(arg)
        break
      default:
        break
    }
  }

  const walkBlock = (block: LuaStmt[]) => {
    scopes.push(new Set())
    for (const st of block) walkStmt(st)
    scopes.pop()
  }

  const walkStmt = (st: LuaStmt) => {
    switch (st.kind) {
      case 'local':
        for (const v of st.values) walkExpr(v)
        for (const n of st.names) scopes[scopes.length - 1].add(n)
        break
      case 'assign':
        for (const t of st.targets) walkExpr(t)
        for (const v of st.values) walkExpr(v)
        break
      case 'expr':
        walkExpr(st.expr)
        break
      case 'if':
        for (const br of st.branches) {
          walkExpr(br.cond)
          walkBlock(br.body)
        }
        if (st.elseBody) walkBlock(st.elseBody)
        break
      case 'while':
        walkExpr(st.cond)
        walkBlock(st.body)
        break
      case 'repeat':
        scopes.push(new Set())
        for (const inner of st.body) walkStmt(inner)
        walkExpr(st.cond)
        scopes.pop()
        break
      case 'for_num':
        walkExpr(st.start)
        walkExpr(st.stop)
        if (st.step) walkExpr(st.step)
        scopes.push(new Set([st.varName]))
        for (const inner of st.body) walkStmt(inner)
        scopes.pop()
        break
      case 'do':
        walkBlock(st.body)
        break
      case 'return':
        for (const v of st.values) walkExpr(v)
        break
      case 'fn_decl':
        scopes[scopes.length - 1].add(st.name)
        scopes.push(new Set(st.params))
        for (const inner of st.body) walkStmt(inner)
        scopes.pop()
        break
      case 'break':
        break
    }
  }

  for (const st of stmts) walkStmt(st)
  return called
}
