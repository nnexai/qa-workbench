#!/bin/sh
# Use Workbench on your own Linux runner from macOS or Linux over SSH.
# Needs only ssh and standard tools here, and an executable ~/qa-runner on the
# runner that starts the Workbench CLI. See docs/android-remote.md.
set -u
umask 077

usage() {
  cat >&2 <<'TEXT'
Usage: sh remote.sh HOST COMMAND

  ui [PORT]            Open the runner's web app here, with APK imports on (default 4185)
  qa ARGS...           Run one Workbench command on the runner
  apk FILE.apk ARGS... Send a local APK and run a command with --apk set to it
  fetch ID [FILE.zip]  Wait for a report and save it here with its screenshots
TEXT
  exit 2
}
fail() { printf '%s\n' "$*" >&2; exit 2; }

[ $# -ge 2 ] || usage
host=$1 command=$2
shift 2
case $host in ''|-*) usage ;; esac

# Not sed, because the one in macOS can add a newline to the argument.
quote() {
  rest=$1
  printf "'"
  while :; do
    case $rest in *"'"*) ;; *) break ;; esac
    printf '%s%s' "${rest%%"'"*}" "'\\''"
    rest=${rest#*"'"}
  done
  printf '%s%s' "$rest" "' "
}
quoted() { for word do quote "$word"; done; }
digest() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum; else shasum -a 256; fi | cut -d ' ' -f 1
}
# Base64 keeps arguments intact whatever the login shell on the runner is, and
# leaves standard input free. An SSH failure is never reported as a result.
remote() {
  script=$1
  shift
  payload=$(printf '%s' "$script" | base64 | tr -d '\n')
  ssh -a -x -o ServerAliveInterval=15 -o ServerAliveCountMax=4 "$@" -- "$host" \
    "sh -c 'eval \"\$(printf %s \"\$1\" | base64 -d)\"' sh $payload"
  status=$?
  [ "$status" -ne 255 ] || fail "SSH to the runner failed. A background run already accepted there may still be active. Check it with: qa verify --list"
  return "$status"
}
scratch='umask 077; d=$(mktemp -d) || exit 2; trap '\''rm -rf "$d"'\'' EXIT; trap "exit 130" HUP INT TERM
d=$(cd -P "$d" && pwd -P) || exit 2
'

case $command in
  ui)
    [ $# -le 1 ] || usage
    port=${1:-4185}
    case $port in ''|0*|*[!0-9]*|??????*) fail "Choose a port from 1024 to 65535." ;; esac
    [ "$port" -ge 1024 ] && [ "$port" -le 65535 ] || fail "Choose a port from 1024 to 65535."
    echo "Open http://127.0.0.1:$port once the app is ready. Press Ctrl-C to close it." >&2
    # The server checks Host and Origin, so both ends need the same port. A
    # connection of its own ends the tunnel together with the server.
    remote "exec env QA_WORKBENCH_APK_IMPORT=1 \"\$HOME/qa-runner\" ui --port $port" \
      -tt -S none -o ExitOnForwardFailure=yes -L "127.0.0.1:$port:127.0.0.1:$port"
    ;;
  qa)
    [ $# -ge 1 ] || usage
    remote "exec \"\$HOME/qa-runner\" $(quoted "$@")" -T
    ;;
  apk)
    [ $# -ge 2 ] || usage
    file=$1
    shift
    [ -f "$file" ] && [ -r "$file" ] || fail "Choose a readable APK file."
    sum=$(digest < "$file")
    [ "${#sum}" -eq 64 ] || fail "Could not read the APK."
    remote "$scratch"'cat > "$d/app.apk"
[ "$(sha256sum < "$d/app.apk" | cut -d " " -f 1)" = '"$sum"' ] || { echo "The APK did not arrive intact. Nothing ran." >&2; exit 2; }
"$HOME/qa-runner" '"$(quoted "$@")"'--apk "$d/app.apk"' -T < "$file"
    ;;
  fetch)
    [ $# -ge 1 ] && [ $# -le 2 ] || usage
    id=$1
    out=${2:-qa-$id.zip}
    case $id in ''|-*|*[!0-9a-f-]*) fail "Use the report ID returned by the run." ;; esac
    [ ! -e "$out" ] && [ ! -L "$out" ] || fail "$out already exists. Choose a new file."
    folder=$(mktemp -d "$(dirname -- "$out")/.qa-fetch.XXXXXX") || fail "Choose a file in a writable folder."
    trap 'rm -rf "$folder"' EXIT
    trap 'exit 130' HUP INT TERM
    remote "$scratch"'"$HOME/qa-runner" verify --result '"$id"' --wait --brief --out "$d/report.zip" --include evidence >&2
code=$?
[ -f "$d/report.zip" ] || exit "$code"
sha256sum < "$d/report.zip" | cut -d " " -f 1 && cat "$d/report.zip" || exit 2
exit "$code"' -n -T > "$folder/reply"
    code=$?
    if [ ! -s "$folder/reply" ]; then
      echo "No report was saved." >&2
      [ "$code" -ne 0 ] || code=2
      exit "$code"
    fi
    { IFS= read -r sum; cat > "$folder/report.zip"; } < "$folder/reply"
    [ "$(digest < "$folder/report.zip")" = "$sum" ] || fail "The report did not arrive intact. Fetch it again."
    # A hard link refuses to replace a file that appeared in the meantime.
    ln "$folder/report.zip" "$out" || fail "Could not create $out."
    echo "Saved $out" >&2
    exit "$code"
    ;;
  *) usage ;;
esac
