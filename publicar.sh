#!/bin/sh
# Uso: ./publicar.sh "Novidade 1" "Novidade 2" ...
# Gera uma nova versão: atualiza APP_VERSION, version.json e o cache do app, e envia para o site.
set -e
cd "$(dirname "$0")"
V=$(date +%Y.%m.%d-%H%M)
sed -i "s/const APP_VERSION='[^']*'/const APP_VERSION='$V'/" casa/index.html
N=$(grep -o "const C='cc-v[0-9]*'" casa/sw.js | grep -o '[0-9]*'); sed -i "s/const C='cc-v$N'/const C='cc-v$((N+1))'/" casa/sw.js
python3 - "$V" "$@" <<'PY'
import json,sys
v=sys.argv[1];notas=sys.argv[2:]
json.dump({"v":v,"titulo":"Nova versão do app disponível","notas":notas},open('casa/version.json','w'),ensure_ascii=False,indent=2)
PY
git add -A && git commit -qm "Versão $V" && git push -q
echo "Publicado: $V"
