'use strict';
'require view';
'require form';
'require fs';
'require uci';
'require ui';

/* Multi-Link Operation.
 *
 * These settings are consumed by /etc/init.d/sbe1v1k-wifi, which owns the
 * wireless configuration on this board. SSID and passphrase are deliberately
 * absent: they live in /etc/config/wireless and are edited under
 * Network -> Wireless. Duplicating a credential into a second file would give
 * it two sources of truth.
 *
 * Applying restarts wireless, which drops every client for up to a couple of
 * minutes - a 5 GHz EHT160 channel is DFS on this regdomain and needs a
 * ~60 s channel availability check before the AP may beacon. */

function band(freq) {
	if (freq >= 5925) return '6 GHz';
	if (freq >= 4900) return '5 GHz';
	if (freq >= 2400) return '2.4 GHz';
	return '';
}

function chan(freq) {
	if (freq == 2484) return 14;
	if (freq == 5935) return 2;
	if (freq >= 5955) return (freq - 5950) / 5;
	if (freq >= 5000) return (freq - 5000) / 5;
	if (freq >= 2412) return (freq - 2407) / 5;
	return 0;
}

function parseLinks(res) {
	var links = [], mldif = null;

	((res || {}).stdout || '').split(/\n/).forEach(function(line) {
		var m = line.match(/^link (\d+) (\S+) (\S+) (\S+) (\S+)$/);
		if (m) {
			links.push({
				id: +m[1], addr: m[2],
				freq: parseInt(m[3], 10) || 0,
				width: m[4], power: m[5]
			});
			return;
		}
		m = line.match(/^mldif (\S+)$/);
		if (m) mldif = m[1];
	});

	links.sort(function(a, b) { return a.id - b.id; });
	return { links: links, mldif: mldif };
}

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('sbe1v1k'),
			L.resolveDefault(fs.exec('/usr/libexec/sbe1v1k-wifilinks', []), {})
		]);
	},

	render: function(data) {
		var st = parseLinks(data[1]);
		var m, s, o;

		m = new form.Map('sbe1v1k', _('Multi-Link Operation (MLO)'),
			_('802.11be MLO joins the 2.4, 5 and 6 GHz radios into one MLD advertising a single SSID. Legacy clients are not excluded — a non-MLO station simply associates to one link.'));

		s = m.section(form.NamedSection, 'mlo', 'mlo', _('Current links'));
		s.anonymous = true;

		o = s.option(form.DummyValue, '_links');
		o.rawhtml = true;
		o.cfgvalue = function() {
			if (!st.links.length)
				return E('p', {}, E('em', {},
					_('No MLD is up. Either MLO is disabled below, or it failed to start and the per-band SSID fallback is running — check Network → Wireless.')));

			var rows = [ E('tr', { 'class': 'tr table-titles' }, [
				E('th', { 'class': 'th' }, _('Link')),
				E('th', { 'class': 'th' }, _('Band')),
				E('th', { 'class': 'th' }, _('Channel')),
				E('th', { 'class': 'th' }, _('Width')),
				E('th', { 'class': 'th' }, _('TX power')),
				E('th', { 'class': 'th' }, _('BSSID'))
			]) ];

			st.links.forEach(function(l) {
				rows.push(E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td' }, 'link %d'.format(l.id)),
					E('td', { 'class': 'td' }, band(l.freq) || '-'),
					E('td', { 'class': 'td' }, l.freq ? '%d (%d MHz)'.format(chan(l.freq), l.freq) : '-'),
					E('td', { 'class': 'td' }, l.width != '-' ? l.width + ' MHz' : '-'),
					E('td', { 'class': 'td' }, l.power != '-' ? l.power + ' dBm' : '-'),
					E('td', { 'class': 'td' }, l.addr)
				]));
			});

			return E('div', {}, [
				E('p', {}, _('MLD interface: %s — one SSID across %d links.')
					.format(st.mldif || '?', st.links.length)),
				E('table', { 'class': 'table' }, rows)
			]);
		};

		s = m.section(form.NamedSection, 'mlo', 'mlo', _('Settings'));
		s.anonymous = true;

		o = s.option(form.Flag, 'enabled', _('Enable MLO'),
			_('When off, the three bands are published as separate SSIDs with -2G / -5G / -6G suffixes.'));
		o.default = '1';
		o.rmempty = false;

		o = s.option(form.ListValue, 'htmode5', _('5 GHz channel width'),
			_('EHT160 spans into the 5250–5330 MHz DFS block on this regdomain, so the radio must complete a ~60 s channel availability check before it can beacon, and the power ceiling there is 24 dBm rather than 30. EHT80 avoids both.'));
		o.value('EHT160', '160 MHz (EHT160)');
		o.value('EHT80', '80 MHz (EHT80)');
		o.value('EHT40', '40 MHz (EHT40)');
		o.default = 'EHT160';

		o = s.option(form.ListValue, 'htmode6', _('6 GHz channel width'),
			_('320 MHz is allowed across the whole 5925–7125 MHz range under LPI with no DFS.'));
		o.value('EHT320', '320 MHz (EHT320)');
		o.value('EHT160', '160 MHz (EHT160)');
		o.value('EHT80', '80 MHz (EHT80)');
		o.default = 'EHT320';

		o = s.option(form.Value, 'txpower', _('TX power'),
			_('Requested EIRP in dBm. This is a request, not an override: the driver clamps it to the regulatory ceiling for each band and channel, so 30 means “use as much as this regdomain allows”. The figure is total EIRP for the radio, not per antenna chain.'));
		o.datatype = 'range(1,30)';
		o.default = '30';

		o = s.option(form.Value, 'punct6', _('6 GHz preamble puncturing'),
			_('802.11be has no 240 MHz width. “240 MHz” is a 320 MHz channel with one 80 MHz block punctured out, given as a bitmap over the sixteen 20 MHz subchannels. 0 disables puncturing. For the default primary (ch 49) the value 15 punctures the bottom 80 MHz, yielding 240 MHz without touching the primary. Since this is strictly less spectrum than plain 320 MHz, leave it at 0 unless part of the block is unusable.'));
		o.datatype = 'range(0,65535)';
		o.default = '0';
		o.depends('htmode6', 'EHT320');

		o = s.option(form.Value, 'country', _('Country code'),
			_('Leave empty to use the board default from /etc/board.json. ath12k is a self-managed regulatory device, so the global domain always reads “00” — that is expected, and the country reaches the radios through hostapd.'));
		o.placeholder = _('board default');

		return m.render();
	},

	handleSaveApply: function(ev, mode) {
		return ui.showModal(_('Restart wireless?'), [
			E('p', _('Applying these settings restarts wireless. Every client is disconnected, and the radios can take up to a couple of minutes to return — a DFS channel availability check alone is about 60 seconds.')),
			E('div', { 'class': 'right' }, [
				E('button', {
					'class': 'btn',
					'click': ui.hideModal
				}, _('Cancel')),
				' ',
				E('button', {
					'class': 'btn cbi-button-action',
					'click': ui.createHandlerFn(this, function() {
						return this.super('handleSaveApply', [ ev, mode ]).then(function() {
							ui.showModal(_('Restarting wireless'), [
								E('p', { 'class': 'spinning' },
									_('Radios are coming back up. This page will not update on its own — reload it in a minute or two.'))
							]);
							return fs.exec('/etc/init.d/sbe1v1k-wifi', [ 'restart' ]);
						}).catch(function(e) {
							ui.addNotification(null, E('p',
								_('Failed to restart wireless: %s').format(e.message)), 'error');
						});
					})
				}, _('Save & restart wireless'))
			])
		]);
	}
});
