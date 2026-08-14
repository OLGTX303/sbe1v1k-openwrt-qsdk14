'use strict';
'require baseclass';
'require fs';

/* Adds the board's manufacturing identity to Status -> Overview.
   Values come from a dedicated read-only helper rather than a generic shell:
   the ACL grants exec on exactly that one script, so holding it cannot be
   turned into arbitrary root command execution. */
return baseclass.extend({
	title: _('Device'),

	load: function() {
		return L.resolveDefault(fs.exec('/usr/libexec/sbe1v1k-vendorinfo', []), {});
	},

	render: function(res) {
		var info = {};

		((res || {}).stdout || '').split(/\n/).forEach(function(line) {
			var m = line.match(/^(\w+)\t(.+)$/);
			if (m)
				info[m[1]] = m[2];
		});

		/* Nothing readable (wrong board, unreadable ART) - render nothing at
		   all rather than an empty section. */
		if (!info.serial && !info.model)
			return null;

		var rows = [
			[ _('Serial Number'), info.serial ],
			[ _('Model'),         info.model ],
			[ _('Hardware Revision'), info.hwrev ],
			[ _('Manufacturer'),  info.manufacturer ]
		].filter(function(r) { return r[1]; });

		var table = E('table', { 'class': 'table' });

		rows.forEach(function(r) {
			table.appendChild(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td left', 'width': '33%' }, r[0]),
				E('td', { 'class': 'td left' }, r[1])
			]));
		});

		return table;
	}
});
