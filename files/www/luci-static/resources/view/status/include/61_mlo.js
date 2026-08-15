'use strict';
'require baseclass';
'require fs';

/* Per-link MLO status.
 *
 * LuCI's own wireless section is driven by iwinfo, which has no MLO support:
 * all three wifi-iface sections resolve to the same MLD netdev, so it shows one
 * band and repeats each client under every radio. This section reads the real
 * per-link state from nl80211 via a small read-only helper instead. */
function band(freq) {
	if (freq >= 5925) return '6 GHz';
	if (freq >= 4900) return '5 GHz';
	if (freq >= 2400) return '2.4 GHz';
	return '';
}

function chan(freq) {
	if (freq == 2484) return 14;
	if (freq >= 5955) return (freq - 5950) / 5;
	if (freq >= 5000) return (freq - 5000) / 5;
	if (freq >= 2412) return (freq - 2407) / 5;
	return 0;
}

return baseclass.extend({
	title: _('Wireless — MLO links'),

	load: function() {
		return L.resolveDefault(fs.exec('/usr/libexec/sbe1v1k-wifilinks', []), {});
	},

	render: function(res) {
		var links = [], stas = [], mldif = null;

		((res || {}).stdout || '').split(/\n/).forEach(function(line) {
			var m = line.match(/^link (\d+) (\S+) (\S+) (\S+) (\S+)$/);
			if (m) {
				links.push({ id: +m[1], addr: m[2],
				             freq: parseInt(m[3], 10) || 0,
				             width: m[4], power: m[5] });
				return;
			}
			m = line.match(/^sta (\S+) (\S+)$/);
			if (m) { stas.push({ mac: m[1], links: m[2] }); return; }
			m = line.match(/^mldif (\S+)$/);
			if (m) mldif = m[1];
		});

		/* No MLD up - the per-band SSID fallback is running, and LuCI's own
		   wireless section already describes that correctly. */
		if (!links.length)
			return null;

		var rows = [ E('tr', { 'class': 'tr table-titles' }, [
			E('th', { 'class': 'th' }, _('Link')),
			E('th', { 'class': 'th' }, _('Band')),
			E('th', { 'class': 'th' }, _('Channel')),
			E('th', { 'class': 'th' }, _('Width')),
			E('th', { 'class': 'th' }, _('TX power')),
			E('th', { 'class': 'th' }, _('BSSID'))
		]) ];

		links.sort(function(a, b) { return a.id - b.id; }).forEach(function(l) {
			rows.push(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, 'link %d'.format(l.id)),
				E('td', { 'class': 'td' }, band(l.freq) || '-'),
				E('td', { 'class': 'td' }, l.freq ? '%d (%d MHz)'.format(chan(l.freq), l.freq) : '-'),
				E('td', { 'class': 'td' }, l.width != '-' ? l.width + ' MHz' : '-'),
				E('td', { 'class': 'td' }, l.power != '-' ? l.power + ' dBm' : '-'),
				E('td', { 'class': 'td' }, l.addr)
			]));
		});

		var out = [
			E('p', {}, _('MLD interface: %s — one SSID across %d links.').format(mldif || '?', links.length)),
			E('table', { 'class': 'table' }, rows)
		];

		if (stas.length) {
			var srows = [ E('tr', { 'class': 'tr table-titles' }, [
				E('th', { 'class': 'th' }, _('Station')),
				E('th', { 'class': 'th' }, _('Association'))
			]) ];
			stas.forEach(function(s) {
				srows.push(E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td' }, s.mac),
					E('td', { 'class': 'td' }, s.links != '-'
						? _('MLO: %s').format(s.links.replace(/link/g, 'link '))
						: _('single link (legacy client)'))
				]));
			});
			out.push(E('h4', {}, _('Associated stations')));
			out.push(E('table', { 'class': 'table' }, srows));
			out.push(E('p', { 'class': 'cbi-section-descr' },
				_('Each station is listed once here. The Wireless section above is driven by iwinfo, which has no MLO support, so it repeats the same client under every radio.')));
		}

		return E('div', {}, out);
	}
});
