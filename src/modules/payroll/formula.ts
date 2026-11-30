import { BadRequestError } from '../../common/errors.js';

/**
 * Safe arithmetic evaluator. Supports numbers, identifiers, + - * / and
 * parentheses. Never executes JavaScript supplied by a template or setting.
 */
type Token = { kind: 'number' | 'identifier' | 'operator' | 'paren'; value: string };

function tokenize(expression: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < expression.length) {
    const char = expression[i]!;
    if (/\s/.test(char)) {
      i += 1;
      continue;
    }
    if (/[0-9.]/.test(char)) {
      let value = '';
      while (i < expression.length && /[0-9.]/.test(expression[i]!)) value += expression[i++]!;
      if (!/^\d+(\.\d+)?$/.test(value)) throw new BadRequestError(`Invalid number: ${value}`, 'INVALID_FORMULA');
      tokens.push({ kind: 'number', value });
      continue;
    }
    if (/[A-Za-z_]/.test(char)) {
      let value = '';
      while (i < expression.length && /[A-Za-z0-9_]/.test(expression[i]!)) value += expression[i++]!;
      tokens.push({ kind: 'identifier', value });
      continue;
    }
    if ('+-*/()'.includes(char)) {
      tokens.push({ kind: '()'.includes(char) ? 'paren' : 'operator', value: char });
      i += 1;
      continue;
    }
    throw new BadRequestError(`Unsupported character in formula: ${char}`, 'INVALID_FORMULA');
  }
  return tokens;
}

export function evaluateFormula(expression: string, variables: Record<string, number>): number {
  const tokens = tokenize(expression);
  let position = 0;

  const peek = () => tokens[position];
  const consume = () => tokens[position++];

  function parsePrimary(): number {
    const token = peek();
    if (!token) throw new BadRequestError('Unexpected end of formula', 'INVALID_FORMULA');
    if (token.kind === 'number') {
      consume();
      return Number(token.value);
    }
    if (token.kind === 'identifier') {
      consume();
      const value = variables[token.value];
      if (value === undefined) throw new BadRequestError(`Unknown formula variable: ${token.value}`, 'INVALID_FORMULA');
      return value;
    }
    if (token.kind === 'paren' && token.value === '(') {
      consume();
      const value = parseExpression();
      const closing = consume();
      if (!closing || closing.kind !== 'paren' || closing.value !== ')') {
        throw new BadRequestError('Missing closing parenthesis', 'INVALID_FORMULA');
      }
      return value;
    }
    throw new BadRequestError(`Unexpected token: ${token.value}`, 'INVALID_FORMULA');
  }

  function parseTerm(): number {
    let value = parsePrimary();
    while (peek()?.kind === 'operator' && ['*', '/'].includes(peek()!.value)) {
      const operator = consume()!.value;
      const right = parsePrimary();
      if (operator === '*') value *= right;
      else {
        if (right === 0) throw new BadRequestError('Division by zero in formula', 'INVALID_FORMULA');
        value /= right;
      }
    }
    return value;
  }

  function parseExpression(): number {
    let value = parseTerm();
    while (peek()?.kind === 'operator' && ['+', '-'].includes(peek()!.value)) {
      const operator = consume()!.value;
      const right = parseTerm();
      value = operator === '+' ? value + right : value - right;
    }
    return value;
  }

  const result = parseExpression();
  if (position !== tokens.length) throw new BadRequestError('Unexpected trailing formula tokens', 'INVALID_FORMULA');
  if (!Number.isFinite(result)) throw new BadRequestError('Formula produced an invalid number', 'INVALID_FORMULA');
  return Math.round(result * 100) / 100;
}
