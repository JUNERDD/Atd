#!/bin/bash
# Copies the atd launcher (Launcher/atd) into the app's Resources/bin with this build's values:
# Release gets the `installed` profile and finds its CLI in the bundle; any other configuration
# gets `development` and the checkout this script is in, whose built CLI it runs. Called by the
# "Install atd launcher" phase of project.yml, before Xcode signs the bundle, which seals it.
set -euo pipefail
resources=${1:?Expected the app Resources directory.}
configuration=${2:?Expected the build configuration.}
here="$(cd "$(dirname "$0")" && pwd -P)"
if [ "$configuration" = Release ]; then
  profile=installed
  checkout=
else
  profile=development
  checkout="$(cd "$here/../../.." && pwd -P)"
fi

# A value as one single-quoted shell word.
quote() {
  local sq="'" escaped="'\\''"
  printf "'%s'" "${1//$sq/$escaped}"
}

mkdir -p "$resources/bin"
next="$resources/bin/.atd.next"
while IFS= read -r line || [ -n "$line" ]; do
  case $line in
    profile=@PROFILE@) printf 'profile=%s\n' "$(quote "$profile")" ;;
    checkout=@CHECKOUT@) printf 'checkout=%s\n' "$(quote "$checkout")" ;;
    *) printf '%s\n' "$line" ;;
  esac
done <"$here/atd" >"$next"
chmod 755 "$next"
mv -f "$next" "$resources/bin/atd"
