#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p fixtures notices
mdn=https://raw.githubusercontent.com/mdn/interactive-examples/9991b045e1561681d3ffc66215b92f68531ec97b
fetch() {
  if [[ ! -e "$2" ]]; then
    curl -fsSL --retry 2 "$1" -o "$2.part"
    echo "$3  $2.part" | shasum -a 256 -c -
    mv "$2.part" "$2"
  fi
  echo "$3  $2" | shasum -a 256 -c -
}
fetch "$mdn/LICENSE" notices/flower-LICENSE 36ffd9dc085d529a7e60e1276d73ae5a030b020313e6c5408593a6ae2af39673
fetch "$mdn/live-examples/media/cc0-videos/flower.mp4" fixtures/input.mp4 0cd83d944a6ca7822b4a8306cecc60a36e859b041f6702c6a1ad9ead78924451
fetch https://archive.org/download/IMG2479Squeaking/IMG_2479%20squeaking.MOV fixtures/phone.mov 070c123c4cf0c1a662da96615239700ab3da588c9cc31bc720ddf232b46fd070
