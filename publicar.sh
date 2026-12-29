#!/bin/sh
# Uso:
#   ./publicar.sh                          -> atualização silenciosa (o app se atualiza sozinho, sem aviso)
#   ./publicar.sh --avisar "Novidade 1" …  -> mostra a faixa "Nova versão" e a tela "O que há de novo"
set -e
cd "$(dirname "$0")"
AV=false; if [ "$1" = "--avisar" ]; then AV=true; shift; fi
V=$(date +%Y.%m.%d-%H%M)
sed -i "s/const APP_VERSION='[^']*'/const APP_VERSION='$V'/" casa/index.html index.html casa/painel.html
N=$(grep -o "const C='cc-v[0-9]*'" casa/sw.js | grep -o '[0-9]*'); sed -i "s/const C='cc-v$N'/const C='cc-v$((N+1))'/" casa/sw.js
python3 - "$V" "$AV" "$@" <<'PY'
import json,sys
v,av,notas=sys.argv[1],sys.argv[2]=='true',sys.argv[3:]
json.dump({"v":v,"avisar":av,"titulo":"Nova versão do app disponível","notas":notas},open('casa/version.json','w'),ensure_ascii=False,indent=2)
PY
git add -A && git commit -qm "Versão $V$( [ $AV = true ] && echo ' (avisada)')" && git push -q
echo "Publicado: $V avisar=$AV"
