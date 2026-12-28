// Commands for command-programs.js (#283). `x` stands for any program; nothing here is ever run.
const NAMES = {                        // each way to compute a name
  "a variable of the environment": "$X", "in quotes": '"$X"', "in braces": "${X}", "command output": "$(cat f)", "backticks": "`cat f`",
  "a brace list": "{l,}s", "a file pattern": "/bin/l?", "a star": "/bin/l*", "a bracket": "/bin/[l]s", "indirect": "${!X}", "an argument": '"$@"', "a number": "$1",
  "a default": "${X:-ls}", "an array": '"${X[0]}"', "a cut": "${X#a}", "arithmetic": "l$((1))", "a file given as a program": "<(cat f)", "part of a name": "l${X}",
};
const PLACES = {                       // each place a program can stand in
  alone: "@ a", "after an assignment": "A=1 @ a", "in a pipeline": "ls | @ a", "after &&": "ls && @ a", "after ;": "ls; @ a", "in the background": "@ a &",
  "in if": "if @ a; then ls; fi", "in then": "if ls; then @ a; fi", "in else": "if ls; then ls; else @ a; fi", "in elif": "if ls; then ls; elif @ a; then ls; fi",
  "in while": "while @ a; do ls; done", "in a loop": "for i in 1; do @ a; done", "in a C loop": "for ((i=0;i<1;i++)); do @ a; done", "in case": "case a in a) @ a;; esac",
  "in a subshell": "( @ a )", "in a group": "{ @ a; }", "in a function": "f() { @ a; }; f", "negated": "! @ a", "timed": "time @ a", "as a coprocess": "coproc @ a",
  "in $( )": "ls $( @ a )", "in quotes in $( )": 'ls "$( @ a )"', "in <( )": "ls <( @ a )", "in a here-document": "cat <<E\n$( @ a )\nE\n",
  "in a here-string": 'cat <<< "$( @ a )"', "in an assignment": "A=$( @ a )", "in arithmetic": "ls $(( $( @ a ) ))", "in [[ ]]": "[[ $( @ a ) ]]", "in a redirect": "ls > $( @ a )",
  "in a default": "ls ${A:-$( @ a )}", "in an array": "A=($( @ a ))", "in a case word": "case $( @ a ) in a) ls;; esac",
  sudo: "sudo -u me @ a", env: "env -i A=1 @ a", nohup: "nohup @ a", timeout: "timeout -k 1 5 @ a", nice: "nice -n 5 @ a", setsid: "setsid -f @ a", xargs: "ls | xargs -n 1 @ a",
  "find -exec": "find . -name a -exec @ {} \\;", command: "command @ a", exec: "exec @ a", "two wrappers": "sudo env A=1 nohup @ a", flock: "flock /tmp/l @ a", "in sh -c": "sh -c '@ a'",
  "in bash -lc": "bash -lc 'ls; @ a'", "in a here-document for bash": "bash <<'E'\n@ a\nE\n", "in a trap": "trap '@ a' EXIT", "in an alias": "alias l='@ a'",
};
export const computed = [
  ...Object.entries(NAMES).map(([kind, name]) => [kind, `${name} a`]),
  // sh -c '…' cannot hold every name of the list as it is, so the places are tried with the plainest one.
  ...Object.entries(PLACES).map(([place, text]) => [place, text.replace("@", "$X")]),
  // D4: a variable is only readable when it surely has its value by then.
  ["used before it is set", "$a; a=ls"], ["set in one branch", "if ls; then a=ls; fi; $a"], ["set after ||", "ls || a=ls; $a"], ["set after &&", "ls && a=ls; $a"],
  ["set in a subshell", "(a=ls); $a"], ["set in a pipeline", "ls | a=ls; $a"], ["set in the background", "a=ls & $a"], ["set in a function", "f() { a=ls; }; f; $a"], ["set for one command", "a=ls ls; $a"],
  ["read", "a=ls; read a; $a"], ["printf -v", "a=ls; printf -v a x; $a"], ["mapfile", "a=ls; mapfile a; $a"], ["+=", "a=ls; a+=x; $a"], ["unset", "a=ls; unset a; $a"], ["a nameref", "declare -n a=b; $a"],
  ["read into a computed name", 'a=ls; read "$b"; $a'], ["computed once", "a=ls; a=$(cat f); $a"], ["made of a computed one", "a=$X; b=l$a; $b"], ["arithmetic", "a=ls; ((a=1)); $a"], ["${a:=}", "a=ls; : ${a:=$X}; $a"],
  ["IFS", "a=lxs; IFS=x; $a"], ["a pattern in a value", "a='l?'; $a"], ["a loop over output", "for a in $(ls); do $a; done"], ["itself", "a=$a; $a"], ["in a loop variable after the loop", "for a in ls; do ls; done; $a"],
  // D3: wrappers.
  ["an unknown option", "sudo --zap ls"], ["an unknown short option", "timeout -z 5 ls"], ["env -S computed", 'env -S "$X"'], ["xargs with a hole", "ls | xargs -I{} {} a"], ["xargs with a hole in text", "ls | xargs -I{} sh -c 'ls {}'"],
  ["xargs sudo", "ls | xargs sudo"], ["find with a hole", "find . -exec {} \\;"], ["find with a hole in text", "find . -exec sh -c 'ls {}' \\;"], ["a computed option value", "timeout $X ls"], ["env with BASH_ENV", "env BASH_ENV=f bash -c ls"],
  ["su -c", 'su me -c "$X"'], ["flock -c", 'flock f -c "$X"'], ["watch", 'watch -n 1 "$X"'], ["busybox", "busybox $X"], ["an empty word first", "a=; $a $X"],
  // D5.
  ["eval", "eval ls"], ["a pipe to sh", "ls | sh"], ["a pipe to sudo bash", "ls | sudo bash"], ["bash -s", "ls | bash -s a"], ["a pipe into a group", "ls | { bash; }"], ["a pipe through tee", "ls | tee f | sh"], ["a redirect to sh", "sh < f"],
  ["sh -c computed", 'sh -c "$X"'], ["sh -c with a computed piece", 'sh -c "ls $X"'], ["sh -c without text", "sh -c"], ["a here-string", 'bash <<< "$X"'], ["a here-document", "bash <<E\n$X\nE\n"], ["bash /dev/stdin", "ls | bash /dev/stdin"],
  ["bash <( )", "bash <(ls)"], ["source /dev/stdin", "ls | source /dev/stdin"], ["source <( )", ". <(ls)"], ["source computed", '. "$X"'], ["a script that may be an option", "for i in a -s; do ls | bash $i; done"], ["a computed script", 'bash "$X"'],
  ["an option from a loop: sh -c", "for i in -c -x; do bash $i '$X a'; done"], ["env -S", "for i in -S -i; do env $i '$X a'; done"], ["find -exec", "for i in -name -exec; do find . $i $X {} +; done"],
  ["options in a variable", "a='-u me sh -c'; sudo $a '$X a'"], ["too many combinations", `${["a", "b", "c"].map((v) => `for ${v} in 0 1 2 3 4 5 6 7 8 9 10; do `).join("")}timeout 5 ls $a $b $c; done; done; done`],
  ["find with computed words", "find . $X"], ["env with a computed value that splits", "env A=$X ls"], ["watch with an option", "watch -n 1 '$X a'"], ["strace", "strace -f $X a"], ["script -c", "script -c '$X a' f"], ["a computed trap", 'trap "$X" EXIT'], ["a computed alias", 'alias l="$X"'],
  ["mapfile -C", 'mapfile -C "$X" -c 1 a'], ["readarray -tC", 'readarray -tC "$X" a'], ["complete -C", 'complete -C "$X" a'], ["compgen -W", "compgen -W '$(ls)'"], ["bind", "bind -x '\"a\": ls'"], ["enable -f", "enable -f f a"], ["hash -p", "hash -p f ls"],
  ["${x@P}", "a=ls; ls ${a@P}"], ["PS4", "PS4='$($X)'; set -x; ls"], ["PROMPT_COMMAND", "PROMPT_COMMAND=$X"], ["BASH_ENV", "BASH_ENV=$X bash f"], ["let", "let 'a[$(ls)]=1'"], ["test -v", "test -v 'a[$(ls)]'"],
  ["[[ -eq ]]", "x='a[$(ls)]'; [[ $x -eq 1 ]]"], ["arithmetic with a text", "x='a[$(ls)]'; ls $((x))"], ["an array index", "x='$(ls)'; ls ${a[$x]}"], ["printf -v with a text", "printf -v 'a[$(ls)]' x"], ["declare with a text", "declare 'a[$(ls)]=1'"], ["fish", "fish -c ls"], ["parallel", "parallel ls"],
  // Found by reviews (#283): a value changed out of sight.
  ["a known name without quotes behind a folder", 'a=l; b=s; "$X"/$a$b a'], ["a folder that splits", "$X/ls a"], ["a script in a folder that splits", "bash $X/a.sh"], ["a HOME of its own", "HOME=$X; $HOME/ls a"], ["a nameref in a function", "f() { local -n r=$1; r=$X; }; a=ls; f a; $a"], ["declare with an escape", "a=ls; declare a\\=cat; $a"], ["read behind a variable", "a=ls; r=read; $r a; $a"], ["read behind command -p", "a=ls; command -p read a; $a"],
  ["$_", "_=ls; cat a; $_"], ["RANDOM", "RANDOM=ls; $RANDOM"], ["PWD", "PWD=ls; cd a; $PWD"], ["declare -u", "f=old; declare -u f; f=new; \"$f\""], ["a nameref set later", "declare -n a; a=b; $a"], ["a DEBUG trap", "trap 'a=$X' DEBUG; a=ls; $a"],
  ["a trap set after", "f() { $a; }; a=ls; f() { $a; }; trap 'a=$X' DEBUG"], ["a hidden value", "a=ls; f() { local a; $a $X; }; f"], ["a function in env", "env 'BASH_FUNC_ls%%=() { $X; }' bash -c ls"], ["env with an odd name", "env a-b=1 $X"],
  ["printf with -v from a variable", "a=ls; o=-v; printf \"$o\" a '%s%s' l s; $a"], ["command printf", "a=ls; command printf \"$o\" a x; $a"], ["printf -vname", "a=ls; printf -va x; $a"], ["read -aname", "a=ls; read -ra; read -aa; $a"], ["declare with a computed option", "a=ls; declare -\"$o\" a; $a"],
  ["read into a brace list", "ab=ls; read {a,c}b; $ab"], ["jobs -x", "jobs -x $X a"], ["fc -s", "fc -s"], ["a cut at a text", "x='a[$(ls)]'; ls ${b:$x}"], ["a cut at a name", "x='a[$(ls)]'; ls ${b:x}"], ["an index in an assignment", "x='$(ls)'; a[$x]=1"], ["declare -i", "x='b[$(ls)]'; declare -i a=$x"],
  ["declare -i, set later", "x='b[$(ls)]'; declare -i a; a=$x"], ["read from a text", "read x <<< 'b[$(ls)]'; ((x))"], ["an index in an array list", "m=(['a[$(ls)]']=1)"], ["an index in an array list from a variable", "x='a[$(ls)]'; m=([$x]=1)"], ["a text for a function", "f() { local b=$1; ((b)); }; f 'a[$(ls)]'"], ["a text for set", "set -- 'a[$(ls)]'; (($1))"], ["a text behind sh -c", "bash -c '(($1))' _ 'a[$(ls)]'"], ["a text in two halves", "x='a[$'; y='($X a)]'; z=$x$y; ((z))"], ["a text put together by a replacement", "x='a[Q($X a)]'; z=${x/Q/\\$}; ((z))"], ["a text in a default", "z=${b:-'a[$(ls)]'}; [[ $z -eq 1 ]]"], ["a loop over texts", "for x in 'b[$(ls)]'; do ((x)); done"], ["sh -c --", "sh -c -- '$X'"], ["escapes in a here-document", "bash <<E\n\\$X a\nE\n"], ["another spelling of stdin", "ls | bash /dev/../dev//stdin"], ["another shell", "ls | tcsh"], ["a shell with a version", "ls | bash-5.3"], ["toybox", "toybox sh -c '$X'"],
  ["sudo -s", "sudo -E -s '$X' a"], ["sudo -i", "sudo -iu me '$X' a"], ["sudo --shell", "sudo --shell '$X' a"], ["env -S with words behind it", "env -S 'A=1' $X"], ["env -- -", "env -- - --unset=b $X"], ["env -vS", "env -vS'-u b' env $X"], ["env -S with its own variable", "env -S '${X} a'"], ["-O behind -c", "bash -c -O extglob '$X a'"], ["-o behind -c", "bash -c -o errexit +O extglob '$X a'"], ["two operands", "bash -oOc errexit extglob '$X a'"], ["source --", "source -- /dev/stdin <<'E'\nls\nE\n"], ["source -p", ". -p /dev stdin"],
  ["an unknown shell option", "bash -Z a"], ["find -exec with a + of its own", "find . -exec flock + bash -c '$X a' \\;"], ["chrt without a priority", "chrt -o -D 0 bash -c '$X a'"], ["a wrapper read wrongly", "nice -- 5 $X"], ["a second find -exec", "find . \"$X\" bash -c '$Y a' \\; -exec echo {} \\;"], ["a find -exec around another", "find . \"$X\" bash -c '$Y a' -exec echo {} \\;"], ["a computed end of find -exec", "find . \"$X\" bash -c '$Y a' \"$Z\""], ["flock -u", "flock -u f bash -c '$X a'"], ["xargs --max-lines", "xargs --max-lines flock f bash -c '$X a'"], ["xargs --eof", "xargs --eof $X"], ["flock --command", "flock f --command '$X'"], ["sudo --login", "sudo --login '$X' a"], ["systemd-run", "systemd-run --user '$X' a"], ["systemd-run -p", 'systemd-run -p "$X" ls'],
  ["su -s", 'su -s "$X" me -c ls'], ["runuser --shell", 'runuser -u me --shell="$X" -- ls'], ["SHELL", "SHELL=$X sudo -s"], ["runuser -c", "runuser -l me -c '$X'"], ["su with an option behind the name", "su me --command='$X'"],
  ["another descriptor", "ls | bash 3<<'E'\nls\nE\n"], ["values that double", `a0=ls;${Array.from({ length: 40 }, (_, i) => `a${i + 1}=$a${i}$a${i};`).join("")}$a40`],
  // D2.
  ["nested too deep", "((((((((( ls ) ) ) ) ) ) ) ) )".replace(/\(/g, "( ")],
  ["a syntax error", "ls | | ls"], ["an open quote", 'ls "a'], ["an open $(", "ls $(ls"],
];

// A known name put together from pieces that can be read: found by its own rule.
export const resolved = [
  ["isHerdrWrite", "a=her; b=dr; $a$b agent prompt x hi"], ["isHerdrWrite", 'a=her; "${a}dr" agent prompt x hi'], ["isHerdrWrite", "$'\\x68erdr' agent prompt x hi"], ["isHerdrWrite", "for a in her; do ${a}dr agent list; done"],
  ["isHerdrWrite", "a=her; sh -c \"${a}dr agent list\""], ["isHerdrWrite", "a=her && b=${a}dr && $b agent list"], ["isHerdrWrite", "local=1; declare a=her; sudo ${a}dr agent list"], ["isGogSend", "a=go; ${a}g gmail send x"],
  ["isHerdrWrite", 'a=her; b=dr; "$HOME/.local/bin/$a$b" agent prompt x hi'], ["isHerdrWrite", "a=her; b=dr; $HOME/$a$b agent list"], ["isHerdrWrite", "\"$X\"/$'\\x68erdr' agent list"],
  ["isHerdrWrite", "bash <<E\nher\\\ndr agent list\nE\n"], ["isHerdrWrite", "a=her; b=dr; bash <<< \"$a$b agent list\""], ["isHerdrWrite", "a=her; for i in x; do sudo -u me \"$X/${a}dr\" agent list; done"], ["isGogSend", 'a=go; "$HOME/bin/${a}g" gmail send x'],
  ["isWhatsapp", "a=whats; cat ${a}app/x"], ["isOmarchyAgent", "a=omar; ${a}chy agent computer click 1 1"],
];

// Commands that run without a card today and still do (O4).
export const everyday = [
  "git status", 'git commit -m "fix: a $b"', "git log --format='%h %s' -n 5 | head", 'git add -A && git commit -F "$M" && git push', "ls -la ~/x", "grep -rn 'a.*b' src | sort | uniq -c", "for f in *.nix; do echo \"$f\"; done",
  "while read -r l; do echo \"$l\"; done < f", 'if [ -f "$F" ]; then cat "$F"; fi', '[ "$x" = y ] && ls', "[[ $x == a* || -z $y ]] && ls", "cat <<'E' > f\n$(x) `y`\nE\n", "cat <<E\n$HOME\nE\n", "python3 -c 'print(1)'", "python3 - <<'E'\nprint('$(x)')\nE\n",
  "bash scripts/test.sh", 'bash "$D/test.sh" a', "sh -c 'ls | head'", "bash -c 'for i in 1 2; do echo $i; done'", "./run.sh", "$HOME/bin/x a", "D=/opt/x; $D/bin/y a", '"$D"/x', '"$(git rev-parse --show-toplevel)/x" a', "B=/opt/x; $B/bin/y; $B a", "p=python3; $p f.py", "for t in ls cat; do $t f; done",
  "nix build .#x 2>&1 | tail -n 5", "sudo systemctl restart x", "sudo -u me ls", "su me -c ls", "su -s /bin/sh me -c ls", "sudo -s ls a", "systemd-run --user -p A=b ls a", "runuser -u me -- ls a", "bash <<E\nls \\$HOME\nE\n", "timeout 30 make", 'timeout "$T" make', "env -u A B=1 make", "env -S 'A=1 ls' a", "FOO=$x make", "nohup ./x > f 2>&1 &", "find . -name '*.js' -exec wc -l {} +", "find . -type f -print0 | xargs -0 grep -l a",
  "ls | xargs -I{} cp {} /tmp", "echo $((1 + 2))", "((i++)); echo $i", "x=$(date +%s); echo $((x / 60))", "f() { echo \"$1\"; }; f a", "trap 'rm -rf \"$d\"' EXIT", "source ~/.bashrc", '. "$D/env.sh"', "command -v ls", "time make", "curl -s https://example.com | jq '.a[]'",
  "ssh host 'ls'", "awk '{print $1}' f", "sed -i 's/a/b/' f", "echo '`x`'", "case $x in a) ls;; *) cat;; esac", "set -euo pipefail; ls", "export PATH=$PATH:/x; ls", "printf '%s\\n' \"$x\"", "mapfile -t a < f; echo \"${a[0]}\"", "a=(1 2); echo \"${a[@]}\"", "watch -n 1 ls", "bash --version", "bash -euo pipefail -c 'ls'", "bash -c -O extglob 'ls a'", "bash -x a.sh -c b", ". -- a.sh", "sh - a.sh", "read -p 'a? ' x", "IFS=, read -r a b < f", "for i in 1 2; do bash a/$i.sh; done", "f() { [ \"$1\" -gt 3 ] && awk '{print $1}' f; }; f 2", "[[ $(awk '{print $1}' f) -eq 3 ]] && ls", "D=/opt/x; printf '%s' \"$X\"; printf \"a $X\"; $D/bin/y", 'find "$D" -name a', 'find "$D" -name "$N" -exec rm {} \\;', 'find "$D" -name "$N" -newer "$F"', 'find "$D" "$E" -name a', 'find . "$X" l""s {} +', 'find "$D" -type f -exec grep -l "$P" {} +', 'env A="$X" make', "a='-u me'; sudo $a ls", "strace -f ls a", "for i in 1 2 3; do timeout 5 cp $i $i.bak; done", "",
];

// What is still missed. Each entry of the list in SECURITY.md has its case here.
export const missed = [
  ["a script file", "bash /tmp/x.sh"], ["code for another program", "python3 -c 'import os; os.system(\"her\" + \"dr\")'"], ["a command for another machine", 'ssh host "$X"'], ["text that arrives while it runs", 'x=$(cat f); [[ $x -eq 1 ]]'],
  ["a launcher that is not known", "mylauncher $X a"], ["an alias or a program of the owner", "h agent prompt x hi"], ["a changed PATH", "PATH=/tmp/x:$PATH ls"], ["a file name put together", 'cat "$(cat f)"'],
];

const long = (text) => text.repeat(Math.ceil(16384 / text.length)).slice(0, 16384);
export const hostile = { ...Object.fromEntries(["$(", "${", "${a:-", "`", '"', '"$(', "(", "{a,", "<<a ", "a|", "a=$a;", "a&&", "[[ ", "((", "case a in ", "@(a|", "bash -c '", "sudo ", "$a", "a=b "].map((text) => [text, long(text)])),
  "known names that double": "a0=ls;" + Array.from({ length: 900 }, (_, i) => `a${i + 1}=$a${i}$a${i};`).join("").slice(0, 16300), "long values": `a=${"x".repeat(8000)};${"ls $a $a;".repeat(900)}`, "names that double": Array.from({ length: 1000 }, (_, i) => `a${i + 1}=$a${i}$a${i};`).join("").slice(0, 16384), "a chain of names": `a0=ls;${Array.from({ length: 480 }, (_, i) => `a${i + 1}=$a${i};`).join("")}$a480`,
  "many combinations": `for a in ${"1 2 3 4 5 6 7 8 9 10 "}; do ${"sudo timeout $a $a $a ls;".repeat(500)} done`, "many uses": `a=ls;${"$a;".repeat(5000)}`, "many values": `for a in ${"b ".repeat(4000)}; do $a$a; done` };
