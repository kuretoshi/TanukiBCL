type RadioInput = (pressed: boolean, pending: boolean) => void;

export function createSteamDeckRadioHold(send: RadioInput, leaseMs = 1_200) {
	let timeout: ReturnType<typeof setTimeout> | undefined;
	let engaged = false;

	function stop(pending: boolean): void {
		clearTimeout(timeout);
		timeout = undefined;
		if (!engaged) return;
		engaged = pending;
		send(false, pending);
	}

	return {
		hold(): void {
			if (!timeout) send(true, false);
			engaged = true;
			clearTimeout(timeout);
			timeout = setTimeout(() => stop(true), leaseMs);
		},
		release: () => stop(false),
	};
}
