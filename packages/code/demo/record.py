#!/usr/bin/env python3
"""Records one real r0 code session as an asciicast v2 file (100 x 28), with Python's standard library only.

The session is real: r0 code runs in a pseudo-terminal and talks to r0 as usual. This script only types for the
user: the prompts given below, and "y" at every "Allow? [y/N...]" question. It never changes what r0 code prints.

Usage: python3 -I record.py OUT.cast PROJECT_DIR -- COMMAND [ARGS...]
  PROMPTS (environment, one per line) are typed at each "r0> " prompt in turn; after the last one it types /quit.
"""
import json, os, pty, re, select, signal, struct, sys, time, fcntl, termios

W, H = 100, 28


def main():
    out, project = sys.argv[1], sys.argv[2]
    cmd = sys.argv[sys.argv.index('--') + 1:]
    prompts = [p for p in os.environ.get('PROMPTS', '').split('\n') if p.strip()]
    events, start = [], time.time()
    pid, fd = pty.fork()
    if pid == 0:
        os.chdir(project)
        os.execvpe(cmd[0], cmd, dict(os.environ, TERM='xterm-256color', COLUMNS=str(W), LINES=str(H)))
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', H, W, 0, 0))
    seen, typed_at = '', 0  # everything printed so far; where the last typing reacted
    deadline = start + float(os.environ.get('MAX_SECONDS', '600'))

    def send(text):
        time.sleep(0.6)
        for ch in text:  # typed at a human pace, so the recording is readable
            os.write(fd, ch.encode())
            time.sleep(0.04)
        os.write(fd, b'\r')

    while time.time() < deadline:
        r, _, _ = select.select([fd], [], [], 0.5)
        if r:
            try:
                data = os.read(fd, 65536)
            except OSError:
                break
            if not data:
                break
            text = data.decode('utf-8', 'replace')
            events.append([round(time.time() - start, 6), 'o', text])
            seen += text
        tail = re.sub(r'\x1b\[[0-9;]*m', '', seen[typed_at:])  # colours off, for matching only
        if re.search(r'Allow\? \[y\/N[^\]]*\]$', tail.rstrip()):  # 'Allow? [y/N]' (0.2.12) or 'Allow? [y/N, or say what to do instead]'
            typed_at = len(seen); send('y')
        elif tail.rstrip().endswith('r0>') or tail.rstrip().endswith('plan>'):
            typed_at = len(seen); send(prompts.pop(0) if prompts else '/quit')
    else:
        os.kill(pid, signal.SIGTERM)
    try:
        os.waitpid(pid, 0)
    except ChildProcessError:
        pass
    header = {'version': 2, 'width': W, 'height': H, 'timestamp': int(start), 'env': {'SHELL': '/bin/bash', 'TERM': 'xterm-256color'}}
    with open(out, 'w') as f:
        f.write(json.dumps(header) + '\n')
        for e in events:
            f.write(json.dumps(e) + '\n')
    print(f'{out}: {len(events)} events, {events[-1][0] if events else 0:.1f} s')


if __name__ == '__main__':
    main()
