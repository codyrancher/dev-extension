"""
A command under a pseudo-terminal, for agents-api's conversation terminals (state-api.mjs).

Until step A5b of the data-model refactor a page's terminal was the apiserver's exec subresource,
whose TTY the container runtime made. agents-api runs the same attach command itself now, and it
needs a TTY that can be resized: tmux draws to the size its terminal says it is, so a pane that
cannot be told its window changed is a pane drawn at the wrong size for good. Node has no
pseudo-terminal of its own, and this pod runs stock node:24 with no node_modules to put node-pty
in. Python's `pty` module and an ioctl on the master are in that image, so this is the PTY: a
process per terminal, small enough to read in one sitting. (util-linux `script` is in the image
too, and cannot be resized: it copies its own terminal's size, and agents-api has none to give it.)

    python3 -I -S pty-relay.py <cols> <rows> -- <command> [args...]

fd 0 is what is typed, written to the terminal as it arrives; fd 1 is everything the terminal
prints, as it is printed; fd 3 takes `<cols> <rows>` lines, each a resize. The command is the
terminal's session leader, so a resize reaches it as SIGWINCH, and closing the terminal is a hangup.

It ends one of two ways. The command exits: whatever it printed last is passed on, and this exits
with its code (128 + the signal, for one that was killed), which agents-api reports to the page as
the exec subresource reported an exit. Or agents-api lets go - fd 0 closes, or SIGTERM or SIGHUP
arrives - and the command is hung up on: the terminal closed, SIGHUP sent, and its whole process
group killed if it is still there two seconds later. That second way is what a tmux client gets
when a page goes, which is what `sessions.sh reap-clients` used to find days later instead.
"""
import errno
import fcntl
import os
import pty
import select
import signal
import struct
import sys
import termios

# What is typed and not yet taken: past this, fd 0 is not read until the command catches up, which
# leaves the rest in the pipe and so in agents-api, which stops reading its socket in turn.
INPUT_MAX = 256 * 1024
READ_MAX = 64 * 1024
# How long a command that was hung up on has to go before its group is killed.
GRACE_S = 2.0
# What is passed on after the command exits: output still in the terminal, not a background job's.
DRAIN_MAX = 1024 * 1024
# A resize nobody could mean: the same bound agents-api checks.
SIZE_MAX = 1000
CONTROL_FD = 3


def say(text):
    try:
        os.write(2, ('pty-relay: %s\n' % text).encode())
    except OSError:
        pass


def size_of(text):
    """`<cols> <rows>` as two whole numbers in range, or None."""
    parts = text.split()

    if len(parts) != 2:
        return None
    try:
        cols, rows = int(parts[0]), int(parts[1])
    except ValueError:
        return None

    return (cols, rows) if 1 <= cols <= SIZE_MAX and 1 <= rows <= SIZE_MAX else None


def set_size(fd, size):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', size[1], size[0], 0, 0))


def write_all(fd, data):
    view = memoryview(data)

    while view:
        view = view[os.write(fd, view):]


def exit_code(status):
    code = os.waitstatus_to_exitcode(status)

    return code if code >= 0 else 128 - code


def reaped(pid):
    """The command's wait status if it has exited, else None. Never blocks."""
    try:
        done, status = os.waitpid(pid, os.WNOHANG)
    except ChildProcessError:
        return 0

    return status if done else None


def wait_for(pid, seconds):
    for _ in range(int(seconds / 0.05)):
        status = reaped(pid)

        if status is not None:
            return status
        select.select([], [], [], 0.05)

    return reaped(pid)


def hang_up(pid, master):
    """The terminal closed under the command, as a window closing would, and its group gone after the grace."""
    try:
        os.close(master)
    except OSError:
        pass
    for sig in (signal.SIGHUP, signal.SIGCONT):
        try:
            os.kill(pid, sig)
        except ProcessLookupError:
            break
    status = wait_for(pid, GRACE_S)

    if status is None:
        # Its own session and group (pty.fork made it a session leader), so this is the command and
        # whatever it left in the foreground - nothing that took a session of its own on the way.
        try:
            os.killpg(pid, signal.SIGKILL)
        except OSError:
            try:
                os.kill(pid, signal.SIGKILL)
            except OSError:
                pass
        status = wait_for(pid, GRACE_S) or 0

    return status


def drain(master):
    """What the terminal still holds once the command has gone, passed on."""
    left = DRAIN_MAX

    while left > 0:
        try:
            data = os.read(master, READ_MAX)
        except OSError:
            return
        if not data:
            return
        left -= len(data)
        write_all(1, data)


def child(command, size):
    # Inherited as ignored across exec, which is not what anything in a terminal expects: Python
    # ignores both for itself, and a shell under this would otherwise never die of a closed pipe.
    for sig in (signal.SIGPIPE, signal.SIGXFSZ):
        signal.signal(sig, signal.SIG_DFL)
    try:
        set_size(0, size)
    except OSError:
        pass
    try:
        os.execvp(command[0], command)
    except OSError as e:
        os.write(1, ('pty-relay: cannot run %s: %s\r\n' % (command[0], e.strerror)).encode())
    os._exit(127)


def main(argv):
    if len(argv) < 4 or argv[2] != '--':
        say('usage: pty-relay.py <cols> <rows> -- <command> [args...]')
        return 2
    size = size_of('%s %s' % (argv[0], argv[1])) or (80, 24)
    command = argv[3:]
    control = CONTROL_FD

    # Not the command's: the control pipe is this process's business, and a tmux client holding it
    # would keep it open after this is gone.
    try:
        os.set_inheritable(control, False)
    except OSError:
        control = None

    pid, master = pty.fork()

    if pid == 0:
        child(command, size)

    os.set_blocking(master, False)
    # Signals arrive as bytes on a pipe the loop below waits on, so a SIGCHLD or a SIGTERM is seen
    # between two selects rather than in the middle of a write.
    wake_r, wake_w = os.pipe()
    os.set_blocking(wake_r, False)
    os.set_blocking(wake_w, False)
    signal.set_wakeup_fd(wake_w, warn_on_full_buffer=False)
    for sig in (signal.SIGCHLD, signal.SIGTERM, signal.SIGHUP, signal.SIGINT):
        signal.signal(sig, lambda *_: None)

    pending = bytearray()
    control_text = b''
    # Whether the command may have exited: at the start, in case it went before the handler was
    # there to say so, and after any signal.
    look = True

    try:
        while True:
            if look:
                look = False
                status = reaped(pid)

                if status is not None:
                    drain(master)
                    return exit_code(status)

            readers = [master, wake_r]

            if len(pending) < INPUT_MAX:
                readers.append(0)
            if control is not None:
                readers.append(control)
            ready, writable, _ = select.select(readers, [master] if pending else [], [])

            if wake_r in ready:
                try:
                    signals = os.read(wake_r, 64)
                except BlockingIOError:
                    signals = b''
                if any(s in (signal.SIGTERM, signal.SIGHUP, signal.SIGINT) for s in signals):
                    return exit_code(hang_up(pid, master))
                look = True
                continue

            if master in ready:
                try:
                    data = os.read(master, READ_MAX)
                except BlockingIOError:
                    data = None
                except OSError as e:
                    # EIO: every holder of the terminal's other end has closed it, which is the command gone.
                    if e.errno != errno.EIO:
                        raise
                    data = b''
                if data == b'':
                    status = wait_for(pid, GRACE_S)

                    return exit_code(status if status is not None else hang_up(pid, master))
                if data:
                    write_all(1, data)

            if master in writable and pending:
                try:
                    del pending[:os.write(master, pending)]
                except BlockingIOError:
                    pass
                except OSError:
                    # The command has gone; the read above hears it on the next pass.
                    pending.clear()

            if 0 in ready:
                data = os.read(0, READ_MAX)

                if not data:
                    return exit_code(hang_up(pid, master))
                pending += data

            if control is not None and control in ready:
                data = os.read(control, 4096)

                if not data:
                    control = None
                    continue
                control_text += data
                while b'\n' in control_text:
                    line, control_text = control_text.split(b'\n', 1)
                    asked = size_of(line.decode('ascii', 'replace'))

                    if asked:
                        set_size(master, asked)
                control_text = control_text[-256:]
    except BrokenPipeError:
        # agents-api is not reading what this prints any more: it has let go.
        return exit_code(hang_up(pid, master))


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
