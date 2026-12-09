import {execFile} from 'node:child_process';

// compile() checks a module without importing its dependencies or executing its statements.
const checkModule = `
import json, sys
try:
    compile(sys.stdin.buffer.read(), "experiment.py", "exec", dont_inherit=True)
except (SyntaxError, ValueError, OverflowError) as error:
    print(json.dumps({"error": getattr(error, "msg", str(error))[:350], "line": getattr(error, "lineno", None)}))
else:
    print(json.dumps({"runtime": "Python " + sys.version.split()[0]}))
`;

function parseWith(command, args, code, signal) {
  return new Promise((resolve, reject) => {
    const child = execFile(command, [...args, '-I', '-S', '-B', '-c', checkModule], {
      signal, timeout: 7000, windowsHide: true, maxBuffer: 16384,
    }, (error, stdout) => {
      if (error) return reject(error);
      try { resolve(JSON.parse(stdout)); } catch { reject(Error('Python 语法检查器未返回结果。')); }
    });
    // An unavailable or stopped interpreter can close its input before the write finishes.
    child.stdin.on('error', () => {});
    child.stdin.end(code, 'utf8');
  });
}

export async function checkPythonSyntax(code, signal) {
  const candidates = process.platform === 'win32' ? [['py', '-3'], ['python3'], ['python']] : [['python3']];
  for (const [command, ...args] of candidates) {
    signal?.throwIfAborted();
    let result;
    try {
      result = await parseWith(command, args, code, signal);
    } catch (error) {
      signal?.throwIfAborted();
      if (error.code === 'ENOENT' || (process.platform === 'win32' && [9009, 103].includes(error.code))) continue;
      throw Error('本机 Python 语法检查器未完成，请核对解释器并接续原工单。');
    }
    if (result.error) {
      const position = result.line ? '第 ' + result.line + ' 行' : '';
      throw Object.assign(Error('Python 源码语法检查失败' + position + '：' + result.error), {code: 'invalid_python'});
    }
    if (typeof result.runtime !== 'string' || !result.runtime.startsWith('Python 3.')) {
      throw Error('Python 语法检查器没有返回可核对的版本。');
    }
    return {syntax: 'passed', runtime: result.runtime, executed: false};
  }
  return {syntax: 'unchecked', reason: '本机未找到 Python 3 解释器', executed: false};
}
