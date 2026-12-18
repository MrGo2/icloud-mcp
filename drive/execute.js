const { spawn } = require('node:child_process');

// Each request has its own process group so cancellation also reaches mdfind
// and osascript while the worker is blocked in a synchronous system call.
function execute(command, args, options, input, signal) {
  if (signal?.aborted) return Promise.resolve({ error: 'CANCELLED' });
  return new Promise(resolve => {
    const child = spawn(command, args, {
      cwd: options.cwd, env: options.env, detached: true, stdio: ['pipe', 'pipe', 'ignore']
    });
    let reason;
    let bytes = 0;
    const chunks = [];
    function stop(code) {
      if (reason || !child.pid || child.exitCode !== null || child.signalCode !== null) return;
      reason = code;
      try { process.kill(-child.pid, 'SIGKILL'); }
      catch { child.kill('SIGKILL'); }
    }
    const abort = () => stop('CANCELLED');
    const timer = setTimeout(() => stop('TIMEOUT'), options.timeout);
    signal?.addEventListener('abort', abort, { once: true });
    child.on('error', () => { reason ??= 'DENIED'; });
    child.stdout.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > options.maxBuffer) stop('TOO_MANY');
      else chunks.push(chunk);
    });
    child.on('close', code => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (reason) return resolve({ error: reason });
      if (code !== 0) return resolve({ error: options.codes?.[code] || 'DENIED' });
      resolve({ output: Buffer.concat(chunks) });
    });
    child.stdin.on('error', () => stop('DENIED'));
    child.stdin.end(JSON.stringify(input));
    if (signal?.aborted) abort();
  });
}

module.exports = { execute };
