import { Focusable, PanelSectionRow } from '@decky/ui';
import type { SteamDeckLobby } from '../../src/common/steamDeckLobby';

export default function LobbySettings({ lobby }: { lobby: SteamDeckLobby }) {
	return (
		<>
			<PanelSectionRow>
				<div style={{ overflowWrap: 'anywhere' }}>
					{lobby.inLobby ? (
						<>
							<div>ホスト（{lobby.hostName}）</div>
							{lobby.self && <div>ロビーに戻ると編集できます。</div>}
							{!lobby.received && <div>ホストの設定を受信待ち</div>}
						</>
					) : (
						'ロビー参加後にホストの設定も表示します。'
					)}
				</div>
			</PanelSectionRow>
			{lobby.groups.map(({ title, rows }) => (
				<PanelSectionRow key={title}>
					<Focusable tabIndex={0} aria-label={title} style={{ width: '100%' }}>
						<table
							style={{
								width: '100%',
								tableLayout: 'fixed',
								borderSpacing: '0 6px',
								fontSize: 14,
								lineHeight: 1.35,
								textAlign: 'center',
								overflowWrap: 'anywhere',
							}}
						>
							<thead>
								<tr>
									<th scope="col" style={{ textAlign: 'left' }}>
										{title}
									</th>
									<th scope="col" style={{ width: '26%' }}>
										ホスト
									</th>
									<th scope="col" style={{ width: '26%' }}>
										自分
									</th>
								</tr>
							</thead>
							<tbody>
								{rows.map(({ label, host, mine }) => (
									<tr key={label}>
										<th scope="row" style={{ textAlign: 'left', fontWeight: 400 }}>
											{label}
										</th>
										<td style={host !== null && host !== mine ? { color: '#70d9ff', fontWeight: 700 } : undefined}>
											{host ?? '—'}
										</td>
										<td>{mine}</td>
									</tr>
								))}
							</tbody>
						</table>
					</Focusable>
				</PanelSectionRow>
			))}
		</>
	);
}
