#!/bin/sh
# What ssh runs for a password machine's sign-in (SSH_ASKPASS, with SSH_ASKPASS_REQUIRE=force), with the prompt as $1.
#
# agents-api runs its own 0700 copy at /workspace/.machines/askpass: ssh executes the helper directly, and the seed's
# files are mode 0644. The password never passes through an argument or the environment: ssh gives this the path of
# the machine's 0600 password file in MACHINE_PASSWORD_FILE, and `cat` prints it to ssh alone.
#
# Only a prompt that asks for a password is answered: one ending in `password:`, in any case, since PAM's
# keyboard-interactive prompt is `(user@host) Password: `. Anything else, a one-time code above all, is refused
# without an answer, and the prompt is left in MACHINE_REFUSED_FILE so the machine's state can name it.
prompt=$1
while :; do
  case $prompt in
    *' ' | *'	') prompt=${prompt%?} ;;
    *) break ;;
  esac
done
case $prompt in
  # A code called a password, and an expired password's replacement, which is the person's to choose.
  *[Oo][Nn][Ee]-[Tt][Ii][Mm][Ee]\ [Pp]assword: | *OTP\ [Pp]assword: | *[Nn]ew\ [Pp]assword: | *[Nn]ew\ UNIX\ password:) ;;
  *[Pp][Aa][Ss][Ss][Ww][Oo][Rr][Dd]:)
    [ -n "${MACHINE_PASSWORD_FILE:-}" ] && [ -f "$MACHINE_PASSWORD_FILE" ] && exec cat -- "$MACHINE_PASSWORD_FILE"
    exit 1
    ;;
esac
[ -n "${MACHINE_REFUSED_FILE:-}" ] && printf '%s\n' "$1" > "$MACHINE_REFUSED_FILE"
exit 1
