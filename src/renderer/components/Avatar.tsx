import { useNosBodyMask } from '../lib/nosCosmetics';
import { retrySnrImage, clearSnrImageRetry } from '../lib/snrImageRetry';
import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { hasVisibleAppearanceChanged, Player } from '../../common/AmongUsState';
import { getCosmetic, redAlive, cosmeticType, getHatDementions, useHatsLoaded, HatDementions } from '../lib/cosmetics';
import Box from '@mui/material/Box';
import MicOff from '@mui/icons-material/MicOff';
import VolumeOff from '@mui/icons-material/VolumeOff';
import WifiOff from '@mui/icons-material/WifiOff';
import LinkOff from '@mui/icons-material/LinkOff';
import ErrorOutlineOutlined from '@mui/icons-material/ErrorOutlineOutlined'; //@ts-ignore
import RadioSVG from '../../../static/radio.svg';
import { Tooltip } from '@mui/material';
import { SocketConfig } from '../../common/ISettings';
import Slider from '@mui/material/Slider';
import LiteAvatar from '../LiteAvatar';
import { isLiteRuntime } from '../../common/appVariant';
import VolumeUp from '@mui/icons-material/VolumeUp';
import IconButton from '@mui/material/IconButton';
import Grid from '@mui/material/Grid';
import { ModsType } from '../../common/Mods';
import { PlayerColorContext } from '../state/contexts';
import { findNosColorIndex, nosDisplayColor } from '../../common/NosSnapshot';
import { useNosAvatar } from '../lib/nosAvatar';

const useStyles = () => ({
	canvas: {
		position: 'absolute',
		width: '100%',
	},
	icon: {
		background: '#ea3c2a',
		position: 'absolute',
		left: '50%',
		top: '50%',
		transform: 'translate(-50%, -50%)',
		border: '2px solid #690a00',
		borderRadius: '50%',
		padding: '2px',
		zIndex: 10,
	},
	iconNoBackground: {
		position: 'absolute',
		left: '50%',
		top: '50%',
		transform: 'translate(-50%, -50%)',
		borderRadius: '50%',
		padding: '2px',
		zIndex: 10,
	},
	relative: {
		position: 'relative',
	},
	slidecontainer: {
		minWidth: '80px',
	},
	innerTooltip: {
		textAlign: 'center',
	},
});

export interface CanvasProps {
	hat: string;
	hat2: string;
	skin: string;
	visor: string;
	visor2: string;
	isAlive: boolean;
	lookLeft: boolean;
	size: number;
	borderColor: string;
	color: number;
	nosColor?: string;
	nosShadow?: string;
	nosSkin?: string;
	nosHat?: string;
	nosHatBack?: string;
	nosVisor?: string;
	nosBodyMask?: string;
	usingRadio: boolean | undefined;
	onClick?: () => void;
	mod: ModsType;
}

export interface AvatarProps {
	talking: boolean;
	borderColor: string;
	isAlive: boolean;
	player: Player;
	size: number;
	deafened?: boolean;
	muted?: boolean;
	connectionState?: 'disconnected' | 'novoice' | 'connected';
	socketConfig?: SocketConfig;
	showborder?: boolean;
	showHat?: boolean;
	lookLeft?: boolean;
	isUsingRadio?: boolean;
	onConfigChange?: (config: SocketConfig, persist: boolean) => void;
	hideWhenAppearanceChanged?: boolean;
	colorPalette?: string[];
	mod: ModsType;
}

interface PlayerConfigTooltipProps {
	name: string;
	config: SocketConfig;
	onChange?: (config: SocketConfig, persist: boolean) => void;
}

const PlayerConfigTooltip: React.FC<PlayerConfigTooltipProps> = function ({ name, config, onChange }) {
	const classes = useStyles();
	const [volume, setVolume] = useState(config.volume);
	const dragging = useRef(false);

	useEffect(() => {
		if (!dragging.current) setVolume(config.volume);
	}, [config.volume]);

	return (
		<Box sx={classes.innerTooltip}>
			<b>{name}</b>
			<Grid container spacing={0} sx={classes.slidecontainer}>
				<Grid>
					<IconButton
						onClick={() => onChange?.({ ...config, isMuted: !config.isMuted }, true)}
						style={{ margin: '1px 1px 0px 0px' }}
						size="large"
					>
						{config.isMuted ? (
							<VolumeOff color="primary" sx={classes.iconNoBackground} />
						) : (
							<VolumeUp color="primary" sx={classes.iconNoBackground} />
						)}
					</IconButton>
				</Grid>
				<Grid size="grow">
					<Slider
						size="small"
						value={volume}
						min={0}
						max={2}
						step={0.02}
						onChange={(_, newValue) => {
							dragging.current = true;
							setVolume(newValue as number);
							onChange?.({ ...config, volume: newValue as number }, false);
						}}
						onChangeCommitted={(_, newValue) => {
							dragging.current = false;
							onChange?.({ ...config, volume: newValue as number }, true);
						}}
						valueLabelDisplay={'auto'}
						valueLabelFormat={(value) => Math.floor(value * 100) + '%'}
						aria-labelledby="continuous-slider"
					/>
				</Grid>
			</Grid>
		</Box>
	);
};

const Avatar: React.FC<AvatarProps> = function ({
	talking,
	deafened,
	muted,
	borderColor,
	isAlive,
	player,
	size,
	connectionState,
	socketConfig,
	showborder,
	showHat,
	isUsingRadio,
	lookLeft = false,
	onConfigChange,
	mod,
	hideWhenAppearanceChanged,
	colorPalette,
}: AvatarProps) {
	const classes = useStyles();
	const playerColors = useContext(PlayerColorContext);
	let icon;
	deafened = deafened === true || socketConfig?.isMuted === true || socketConfig?.volume === 0;
	switch (connectionState) {
		case 'connected':
			if (deafened) {
				icon = <VolumeOff sx={classes.icon} />;
			} else if (muted) {
				icon = <MicOff sx={classes.icon} />;
			}
			break;
		case 'novoice':
			icon = <LinkOff sx={classes.icon} style={{ background: '#e67e22', borderColor: '#694900' }} />;
			break;
		case 'disconnected':
			icon = <WifiOff sx={classes.icon} />;
			break;
	}
	if (player.bugged) {
		icon = <ErrorOutlineOutlined sx={classes.icon} style={{ background: 'red', borderColor: '' }} />;
	}
	const normalizeHatId = (hatId: string | undefined) => (hatId === 'hat_NoHat' ? '' : hatId || '');
	const normalizeSkinId = (skinId: string | undefined) => (skinId === 'skin_None' ? '' : skinId || '');
	const normalizeVisorId = (visorId: string | undefined) => (visorId === 'visor_EmptyVisor' ? '' : visorId || '');
	const hasDisplayOutfit = player.currentOutfit > 0 && player.currentOutfit <= 10;
	const nosColor = mod === 'NoS' ? findNosColorIndex(player.nosPlayer, playerColors) : -1;
	const displayColor =
		nosColor >= 0
			? nosColor
			: hasDisplayOutfit && player.appearanceColorId >= 0
				? player.appearanceColorId
				: player.colorId;
	const displayHat = normalizeHatId(
		mod === 'NoS' && player.nosPlayer?.hat
			? player.nosPlayer.hat.name
			: hasDisplayOutfit || player.appearanceHatId.startsWith('Modded_')
				? player.appearanceHatId
				: player.hatId
	);
	const displaySkin = normalizeSkinId(
		mod === 'NoS' && player.nosPlayer?.skin
			? player.nosPlayer.skin.name
			: hasDisplayOutfit || player.appearanceSkinId.startsWith('Modded_')
				? player.appearanceSkinId
				: player.skinId
	);
	const displayVisor = normalizeVisorId(
		mod === 'NoS' && player.nosPlayer?.visor
			? player.nosPlayer.visor.name
			: hasDisplayOutfit || player.appearanceVisorId.startsWith('Modded_')
				? player.appearanceVisorId
				: player.visorId
	);
	const displayHat2 = normalizeHatId(player.snrHat2Id);
	const displayVisor2 = normalizeVisorId(player.snrVisor2Id);
	const displayName = player.appearanceName || player.name;
	const simpleAvatar = isLiteRuntime();
	const hideAvatar = hideWhenAppearanceChanged === true && hasVisibleAppearanceChanged(player);
	const canvas = simpleAvatar ? (
		<LiteAvatar
			colorPalette={colorPalette ?? playerColors[displayColor]}
			player={player}
			size={size}
			talking={talking}
			borderColor={borderColor}
			isAlive={isAlive}
			lookLeft={lookLeft}
			showborder={showborder}
			isUsingRadio={isUsingRadio}
			mod={mod}
		/>
	) : (
		<Canvas
			color={displayColor}
			nosSkin={mod === 'NoS' ? player.nosCosmetics?.skin : undefined}
			nosHat={mod === 'NoS' && showHat !== false ? player.nosCosmetics?.hat : undefined}
			nosHatBack={mod === 'NoS' && showHat !== false ? player.nosCosmetics?.hatBack : undefined}
			nosVisor={mod === 'NoS' && showHat !== false ? player.nosCosmetics?.visor : undefined}
			nosBodyMask={mod === 'NoS' && showHat !== false ? player.nosCosmetics?.bodyMask : undefined}
			nosColor={mod === 'NoS' ? nosDisplayColor(player) : undefined}
			nosShadow={mod === 'NoS' ? player.nosAppearanceShadow : undefined}
			hat={showHat === false ? '' : displayHat}
			visor={showHat === false ? '' : displayVisor}
			hat2={showHat === false ? '' : displayHat2}
			visor2={showHat === false ? '' : displayVisor2}
			skin={displaySkin}
			isAlive={isAlive}
			lookLeft={lookLeft === true}
			borderColor={talking ? borderColor : showborder === true ? '#ccbdcc86' : 'transparent'}
			size={size}
			usingRadio={isUsingRadio}
			mod={mod}
		/>
	);

	if (socketConfig) {
		return (
			<Tooltip
				title={<PlayerConfigTooltip name={displayName} config={socketConfig} onChange={onConfigChange} />}
				leaveDelay={300}
				arrow
				placement="top"
			>
				<Box sx={classes.relative}>
					<Box sx={{ visibility: hideAvatar ? 'hidden' : 'visible' }}>{canvas}</Box>
					{icon}
				</Box>
			</Tooltip>
		);
	} else {
		return (
			<Box sx={classes.relative}>
				<Box sx={{ visibility: hideAvatar ? 'hidden' : 'visible' }}>{canvas}</Box>
				{icon}
			</Box>
		);
	}
};

interface UseCanvasStylesParams {
	isAlive: boolean;
	dementions: {
		hat: HatDementions;
		hatBack: HatDementions;
		hat2: HatDementions;
		hat2Back: HatDementions;
		visor: HatDementions;
		visor2: HatDementions;
		skin: HatDementions;
	};
	lookLeft: boolean;
	size: number;
	borderColor: string;
	scaleOutfit: boolean;
}
// Mod placements were calibrated on a 100px canvas. The player grid can resize
// independently of the nominal size prop, so use the actual containing width.
function layerLeft(props: UseCanvasStylesParams, left: string): string {
	if (props.scaleOutfit) return `calc(${left === '0' ? '0%' : left.replace(/px$/, '%')} - 5.75%)`;
	return `calc(${left} + ${Math.max(2, props.size / 40) / 2 - 7}px)`;
}
const useCanvasStyles = (props: UseCanvasStylesParams) => ({
	base: {
		width: '105%',
		position: 'absolute',
		top: '22%',
		left: props.scaleOutfit ? '-7%' : -7,
		zIndex: 6,
	},
	hat: {
		pointerEvents: 'none',
		width: props.dementions.hat.width,
		position: 'absolute',
		top: `calc(22% + ${props.dementions.hat.top})`,
		left: layerLeft(props, props.dementions.hat.left),
		zIndex: 30,
		display: props.isAlive ? 'block' : 'none',
	},
	hat2: {
		pointerEvents: 'none',
		width: props.dementions.hat2.width,
		position: 'absolute',
		top: `calc(22% + ${props.dementions.hat2.top})`,
		left: layerLeft(props, props.dementions.hat2.left),
		zIndex: 10,
		display: props.isAlive ? 'block' : 'none',
	},
	hatBack: {
		pointerEvents: 'none',
		width: props.dementions.hatBack.width,
		position: 'absolute',
		top: `calc(22% + ${props.dementions.hatBack.top})`,
		left: layerLeft(props, props.dementions.hatBack.left),
		zIndex: 4,
		display: props.isAlive ? 'block' : 'none',
	},
	hat2Back: {
		pointerEvents: 'none',
		width: props.dementions.hat2Back.width,
		position: 'absolute',
		top: `calc(22% + ${props.dementions.hat2Back.top})`,
		left: layerLeft(props, props.dementions.hat2Back.left),
		zIndex: 5,
		display: props.isAlive ? 'block' : 'none',
	},
	skin: {
		pointerEvents: 'none',
		width: props.dementions.skin.width,
		position: 'absolute',
		top: `calc(22% + ${props.dementions.skin.top})`,
		left: layerLeft(props, props.dementions.skin.left),
		zIndex: 7,
		display: props.isAlive ? 'block' : 'none',
	},
	visor: {
		pointerEvents: 'none',
		width: props.dementions.visor.width,
		position: 'absolute',
		top: `calc(22% + ${props.dementions.visor.top})`,
		left: layerLeft(props, props.dementions.visor.left),
		zIndex: 40,
		display: props.isAlive ? 'block' : 'none',
	},
	visor2: {
		pointerEvents: 'none',
		width: props.dementions.visor2.width,
		position: 'absolute',
		top: `calc(22% + ${props.dementions.visor2.top})`,
		left: layerLeft(props, props.dementions.visor2.left),
		zIndex: 20,
		display: props.isAlive ? 'block' : 'none',
	},
	avatar: {
		borderRadius: '50%',
		position: 'relative',
		borderStyle: 'solid',
		transition: 'border-color .2s ease-out',
		borderColor: props.borderColor,
		borderWidth: Math.max(2, props.size / 40),
		transform: props.lookLeft ? 'scaleX(-1)' : 'scaleX(1)',
		width: '100%',
		paddingBottom: '100%',
		cursor: 'pointer',
	},
	radio: {
		position: 'absolute',
		left: '70%',
		top: '80%',
		width: '30px',
		transform: 'translate(-50%, -50%)',
		fill: 'white',
		padding: '2px',
		zIndex: 12,
	},
});

const Canvas = React.memo(function Canvas({
	hat,
	hat2,
	skin,
	visor,
	visor2,
	isAlive,
	lookLeft,
	size,
	borderColor,
	color,
	nosColor,
	nosShadow,
	nosSkin,
	nosHat,
	nosHatBack,
	nosVisor,
	nosBodyMask,
	usingRadio,
	onClick,
	mod,
}: CanvasProps) {
	const nosAvatar = useNosAvatar(isAlive, nosColor, nosShadow);
	const bodyMask = useNosBodyMask(isAlive ? nosBodyMask : undefined);
	const hatsLoaded = useHatsLoaded();
	const hatImg = useMemo(() => {
		return {
			base: getCosmetic(color, isAlive, cosmeticType.base),
			hat_front:
				nosHat ??
				(!hatsLoaded && mod !== 'SUPER_NEW_ROLES' ? '' : getCosmetic(color, isAlive, cosmeticType.hat, hat, mod)),
			hat_back:
				nosHatBack ??
				(!hatsLoaded && mod !== 'SUPER_NEW_ROLES' ? '' : getCosmetic(color, isAlive, cosmeticType.hat_back, hat, mod)),
			skin:
				nosSkin ??
				(!hatsLoaded && mod !== 'SUPER_NEW_ROLES' ? '' : getCosmetic(color, isAlive, cosmeticType.skin, skin, mod)),
			visor:
				nosVisor ??
				(!hatsLoaded && mod !== 'SUPER_NEW_ROLES' ? '' : getCosmetic(color, isAlive, cosmeticType.visor, visor, mod)),
			hat2_front:
				!hatsLoaded && mod !== 'SUPER_NEW_ROLES' ? '' : getCosmetic(color, isAlive, cosmeticType.hat, hat2, mod),
			hat2_back:
				!hatsLoaded && mod !== 'SUPER_NEW_ROLES' ? '' : getCosmetic(color, isAlive, cosmeticType.hat_back, hat2, mod),
			visor2:
				!hatsLoaded && mod !== 'SUPER_NEW_ROLES' ? '' : getCosmetic(color, isAlive, cosmeticType.visor, visor2, mod),
			dementions: {
				hat: nosHat ? { top: '-52%', width: '140%', left: '-18px' } : getHatDementions(hat, mod, cosmeticType.hat),
				hatBack: nosHatBack
					? { top: '-52%', width: '140%', left: '-18px' }
					: getHatDementions(hat, mod, cosmeticType.hat_back),
				hat2: getHatDementions(hat2, mod, cosmeticType.hat),
				hat2Back: getHatDementions(hat2, mod, cosmeticType.hat_back),
				visor: nosVisor
					? { top: '-52%', width: '140%', left: '-18px' }
					: getHatDementions(visor, mod, cosmeticType.visor),
				visor2: getHatDementions(visor2, mod, cosmeticType.visor),
				skin: nosSkin ? { top: '-52%', width: '140%', left: '-18px' } : getHatDementions(skin, mod, cosmeticType.skin),
			},
		};
	}, [color, hat, hat2, skin, visor, visor2, hatsLoaded, isAlive, mod, nosSkin, nosHat, nosHatBack, nosVisor]);

	const classes = useCanvasStyles({
		isAlive,
		dementions: hatImg.dementions,
		lookLeft,
		size,
		borderColor,
		scaleOutfit: mod === 'SUPER_NEW_ROLES' || mod === 'NoS',
	});
	const onerror = (e: React.SyntheticEvent<HTMLImageElement>) => {
		e.currentTarget.style.display = 'none';
		retrySnrImage(e.currentTarget);
	};

	const onload = (e: React.SyntheticEvent<HTMLImageElement>) => {
		e.currentTarget.style.display = '';
		clearSnrImageRetry(e.currentTarget);
	};

	const bodyMaskStyle = bodyMask
		? {
				WebkitMaskImage: `url(${bodyMask})`,
				maskImage: `url(${bodyMask})`,
				WebkitMaskSize: '140% auto',
				maskSize: '140% auto',
				WebkitMaskPosition: '-23.75cqw -30cqw',
				maskPosition: '-23.75cqw -30cqw',
				WebkitMaskRepeat: 'no-repeat',
				maskRepeat: 'no-repeat',
			}
		: {};
	const hatElement = (
		<>
			{hatImg.hat2_back && (
				<Box
					component="img"
					src={hatImg.hat2_back}
					sx={classes.hat2Back}
					style={{ zIndex: 5 }}
					onError={onerror}
					onLoad={onload}
				/>
			)}
			{hatImg.hat_back && (
				<Box
					component="img"
					src={hatImg.hat_back}
					sx={classes.hatBack}
					style={{ zIndex: 4 }}
					onError={onerror}
					onLoad={onload}
				/>
			)}
			{hatImg.hat2_front && (
				<Box
					component="img"
					src={hatImg.hat2_front}
					sx={classes.hat2}
					style={{ zIndex: 10 }}
					onError={onerror}
					onLoad={onload}
				/>
			)}
			{hatImg.visor2 && (
				<Box
					component="img"
					src={hatImg.visor2}
					sx={classes.visor2}
					style={{ zIndex: 20 }}
					onError={onerror}
					onLoad={onload}
				/>
			)}
			{hatImg.hat_front && (
				<Box
					component="img"
					src={hatImg.hat_front}
					sx={classes.hat}
					style={{ zIndex: 30 }}
					onError={onerror}
					onLoad={onload}
				/>
			)}
			{hatImg.visor && (
				<Box
					component="img"
					src={hatImg.visor}
					sx={classes.visor}
					style={{ zIndex: 40 }}
					onError={onerror}
					onLoad={onload}
				/>
			)}
		</>
	);

	return (
		<>
			<Box sx={classes.avatar} onClick={onClick}>
				<Box
					sx={classes.avatar}
					style={{
						overflow: 'hidden',
						containerType: bodyMask ? 'inline-size' : undefined,
						position: 'absolute',
						top: Math.max(2, size / 40) * -1,
						left: Math.max(2, size / 40) * -1,
						transform: 'unset',
					}}
				>
					<Box sx={{ position: 'absolute', inset: 0, zIndex: 6, ...bodyMaskStyle }}>
						<Box
							component="img"
							src={nosAvatar || hatImg.base}
							sx={classes.base}
							onError={(e: React.SyntheticEvent<HTMLImageElement>) => {
								e.currentTarget.onerror = null;
								e.currentTarget.src = redAlive;
							}}
						/>

						{hatImg.skin && (
							<Box component="img" src={hatImg.skin} sx={classes.skin} onError={onerror} onLoad={onload} />
						)}
					</Box>
					{hatElement}
				</Box>
				{usingRadio && <Box component="img" src={RadioSVG} sx={classes.radio} />}
			</Box>
		</>
	);
});

export default Avatar;
