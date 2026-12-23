#!/bin/sh
set -eu

app_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)

if [ "${1-}" = "--launch-deck-mod" ]; then
	case "${2-}" in
		nos | snr)
			exec steam -applaunch 945360 "--tanukibcl-deck-mod=$2"
			;;
		*)
			printf '%s\n' 'Expected NoS (nos) or SuperNewRoles (snr).' >&2
			exit 2
			;;
	esac
fi

runtime_dir="/run/user/$(id -u)"
if [ -d "$runtime_dir" ]; then
	exec 9>"$runtime_dir/tanukibcl-update.lock"
	if ! flock -sn 9; then
		printf '%s\n' 'TanukiBCL is being updated. Try again when the update finishes.' >&2
		exit 1
	fi
fi

install_config="$HOME/.config/bettercrewlinkkai"
if mkdir -p -- "$install_config" && record=$(mktemp "$install_config/.steam-deck-install.XXXXXX"); then
	if ! printf '%s\n' "$app_dir" > "$record" || ! mv -fT -- "$record" "$install_config/steam-deck-install"; then
		rm -f -- "$record"
	fi
fi

snr_dir="$HOME/Applications/AmongUs SNR"
snr_proton="$snr_dir/.proton-tool/proton"
if [ -x "$snr_proton" ]; then
	for arg do
		[ "$arg" = --tanukibcl-deck-mod=snr ] || continue
		export STEAM_COMPAT_DATA_PATH="$snr_dir/.proton-snr"
		for launch_arg do
			shift
			case "$launch_arg" in
				*/proton) set -- "$@" "$snr_proton" ;;
				*) set -- "$@" "$launch_arg" ;;
			esac
		done
		break
	done
fi

if [ "${XDG_CURRENT_DESKTOP-}" = gamescope ] || [ "${STEAM_MULTIPLE_XWAYLANDS-}" = 1 ]; then
	for arg do
		[ "$arg" != -- ] || break
		[ "$arg" = --steam-deck ] || continue
		if [ "${DISPLAY+x}" = x ]; then
			export BETTERCREWLINK_GAME_DISPLAY="$DISPLAY"
		else
			unset BETTERCREWLINK_GAME_DISPLAY
		fi
		export BETTERCREWLINK_GAMESCOPE_OVERLAY=1
		export DISPLAY=:0
		exec "$app_dir/TanukiBCL.bin" --ozone-platform=x11 "$@"
	done
fi

exec "$app_dir/TanukiBCL.bin" "$@"
