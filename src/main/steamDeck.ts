import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const steamDeckModFlag = '--tanukibcl-deck-mod=';

export function getSteamDeckCommand(argv = process.argv, platform = process.platform): string[] | undefined {
	if (platform !== 'linux') return;
	const separator = argv.indexOf('--');
	const appArgs = separator === -1 ? argv : argv.slice(0, separator);
	if (appArgs.includes('--steam-deck')) return separator === -1 ? [] : argv.slice(separator + 1);
}

export function getSteamDeckModLaunch(args: string[], home = homedir()) {
	const flags = args.filter((arg) => arg.startsWith(steamDeckModFlag));
	if (!flags.length) return undefined;
	const mod = flags[0].slice(steamDeckModFlag.length);
	const folder = mod === 'nos' ? 'AmongUs NoS' : mod === 'snr' ? 'AmongUs SNR' : '';
	if (!folder || flags.length > 1) throw new Error('Choose one Among Us MOD, NoS or SuperNewRoles.');

	const gameDirectory = join(home, 'Applications', folder);
	const game = join(gameDirectory, 'Among Us.exe');
	const launchArgs = args.filter((arg) => !arg.startsWith(steamDeckModFlag));
	const gameIndex = launchArgs.findIndex((arg) => /(?:^|[\\/])Among Us\.exe$/i.test(arg));
	if (gameIndex < 0) throw new Error('Steam did not specify the Among Us executable.');
	launchArgs[gameIndex] = game;
	const modId = mod === 'nos' ? 'NoS' : 'SUPER_NEW_ROLES';
	return { gameDirectory, game, launchArgs, modId } as const;
}

export function launchSteamDeckGame([executable, ...args]: string[]) {
	const env = { ...process.env };
	if (env.BETTERCREWLINK_GAMESCOPE_OVERLAY === '1') {
		const gameDisplay = env.BETTERCREWLINK_GAME_DISPLAY;
		if (gameDisplay === undefined) delete env.DISPLAY;
		else env.DISPLAY = gameDisplay;
		delete env.BETTERCREWLINK_GAMESCOPE_OVERLAY;
		delete env.BETTERCREWLINK_GAME_DISPLAY;
	}
	const mod = getSteamDeckModLaunch(args);
	if (!mod) return spawn(executable, args, { env, stdio: 'inherit' });

	if (!existsSync(mod.game) || !existsSync(join(mod.gameDirectory, 'winhttp.dll'))) {
		throw new Error(`The Among Us MOD is missing from ${mod.gameDirectory}.`);
	}
	const overrides = env.WINEDLLOVERRIDES?.split(';').filter(Boolean) ?? [];
	overrides.push('winhttp.dll=n,b');
	env.WINEDLLOVERRIDES = overrides.join(';');
	env.STEAM_COMPAT_INSTALL_PATH = mod.gameDirectory;
	return spawn(executable, mod.launchArgs, { env, cwd: mod.gameDirectory, stdio: 'inherit' });
}
