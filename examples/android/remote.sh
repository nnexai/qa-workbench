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
  register NAME FILE.apk JOURNEY.json [ENVIRONMENT POLICY.json]
                       Add a new app from local files. A staging policy needs an
                       environment that is already configured on the runner
  explore FILE.apk ENVIRONMENT POLICY.json ARGS...
                       Find a route in a local staging build. Needs --may-tap LABELS,
                       --visible TEXT or --visible-id ID, and --plan or --expect STAMP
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
# Sets size and sum for a file that is about to be sent.
measure() {
  [ -f "$1" ] && [ -r "$1" ] || fail "Choose a readable $2 file."
  size=$(wc -c < "$1" | tr -d ' ')
  [ "$size" -gt 0 ] && [ "$size" -le "$(($3 * 1048576))" ] || fail "The $2 file must not be empty or larger than $3 MiB."
  sum=$(digest < "$1")
  [ "${#sum}" -eq 64 ] || fail "Could not read the $2 file."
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
  [ "$status" -ne 255 ] || fail "SSH to the runner failed. Work already accepted there may still finish. Check it with: qa verify --list or qa android list"
  return "$status"
}
scratch='umask 077; d=$(mktemp -d) || exit 2; trap '\''rm -rf "$d"'\'' EXIT; trap "exit 130" HUP INT TERM PIPE
d=$(cd -P "$d" && pwd -P) || exit 2
'
# Runs a command on local files that arrive as one stream in a fixed order. The
# runner cuts the JSON files off its end, so no read can take bytes that belong
# to the next file. The caller sets total and checks.
deliver() {
  remote "$scratch"'intact() { [ "$(sha256sum < "$d/$1" | cut -d " " -f 1)" = "$2" ]; }
part() { tail -c "$2" "$d/app.apk" > "$d/$1" && truncate -s "-$2" "$d/app.apk" && intact "$1" "$3"; }
head -c '"$((total + 1))"' > "$d/app.apk"
{ [ "$(wc -c < "$d/app.apk")" -eq '"$total"' ] && '"$checks"'; } || { echo "The files did not arrive intact. '"$1"'" >&2; exit 2; }
"$HOME/qa-runner" android '"$2"' < /dev/null' -T
}
check_name() {
  case $1 in ''|-*|*[!a-z0-9-]*) fail "Use lowercase letters, digits and hyphens for the app and environment names." ;; esac
}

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
  register)
    [ $# -eq 3 ] || [ $# -eq 5 ] || usage
    check_name "$1"
    check_name "${4-none}"
    measure "$2" APK 160
    total=$size checks="intact app.apk $sum" options='--journey "$d/journey.json"'
    measure "$3" journey 1
    total=$((total + size)) checks="part journey.json $size $sum && $checks"
    if [ $# -eq 5 ]; then
      measure "$5" policy 1
      total=$((total + size)) checks="part policy.json $size $sum && $checks"
      options="$options --environment $(quoted "$4")--staging \"\$d/policy.json\""
    fi
    {
      cat < "$2" && cat < "$3" && if [ $# -eq 5 ]; then cat < "$5"; fi
    } | deliver "Nothing was registered." "add $(quoted "$1")--apk \"\$d/app.apk\" $options"
    ;;
  explore)
    [ $# -ge 4 ] || usage
    apk=$1 environment=$2 policy=$3
    shift 3
    check_name "$environment"
    # Only these options pass, so no argument can name another file on the runner.
    goals=0 taps=0 modes=0 open=
    for word do
      if [ -n "$open" ]; then
        case $word in -*) fail "Write $open=VALUE if the value starts with a hyphen." ;; esac
        open=
        continue
      fi
      flag=${word%%=*}
      case $flag in
        --visible|--visible-id) goals=$((goals + 1)) open=$flag ;;
        --may-tap) taps=1 open=$flag ;;
        --expect) modes=$((modes + 1)) open=$flag ;;
        --hint|--title|--max-steps|--save-as) open=$flag ;;
        --plan) modes=$((modes + 1)) ;;
        --allow-commit|--json) ;;
        *) fail "explore does not accept $word." ;;
      esac
      [ "$flag" = "$word" ] || open=
    done
    [ -z "$open" ] || fail "$open needs a value."
    [ "$taps" -eq 1 ] || fail "List the exact labels it may tap with --may-tap TEXT,TEXT."
    [ "$goals" -eq 1 ] || fail "Choose one goal with --visible TEXT or --visible-id ID."
    [ "$modes" -eq 1 ] || fail "Preview with --plan, then start with --expect STAMP."
    measure "$apk" APK 160
    total=$size checks="intact app.apk $sum"
    measure "$policy" policy 1
    total=$((total + size)) checks="part policy.json $size $sum && $checks"
    { cat < "$apk" && cat < "$policy"; } | deliver "Nothing was explored." \
      "explore --apk \"\$d/app.apk\" --environment $(quoted "$environment")--staging \"\$d/policy.json\" --agent $(quoted "$@")"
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
