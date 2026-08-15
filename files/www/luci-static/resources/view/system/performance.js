'use strict';
'require view';
'require form';
'require fs';
'require poll';
'require uci';
'require ui';

/* CPU performance mode.
 *
 * The governor list is read from the kernel rather than hardcoded: writing a
 * governor the kernel was not built with silently fails, and the page would
 * then show a setting that never took effect. Whatever
 * scaling_available_governors reports is what the dropdown offers. */

function parseStatus(res) {
	var out = { policies: [], avail: [], freqs: [], load: null };

	((res || {}).stdout || '').split(/\n/).forEach(function(line) {
		var m = line.match(/^policy (\S+) (\S+) (\d+) (\d+) (\d+)$/);
		if (m) {
			out.policies.push({
				name: m[1], governor: m[2],
				cur: +m[3], min: +m[4], max: +m[5]
			});
			return;
		}

		m = line.match(/^avail (.+)$/);
		if (m) { out.avail = m[1].trim().split(/\s+/); return; }

		m = line.match(/^freqs (.+)$/);
		if (m) { out.freqs = m[1].trim().split(/\s+/); return; }

		m = line.match(/^load (\S+) (\S+) (\S+)$/);
		if (m) out.load = [ m[1], m[2], m[3] ];
	});

	return out;
}

var GOV_HELP = {
	performance:  _('Always run at the highest frequency. Lowest latency, highest heat and power draw. This is the kernel default for this board and what the stock firmware uses.'),
	ondemand:     _('Raise the frequency quickly under load and drop it when idle. Noticeably cooler at idle; brief latency at the start of a burst.'),
	conservative: _('Like ondemand, but ramps up gradually. Coolest of the scaling governors, and the slowest to react.'),
	powersave:    _('Always run at the lowest frequency. Expect a large throughput loss - routing and WiFi will be limited.'),
	userspace:    _('Hold a fixed frequency chosen below.')
};

function mhz(khz) {
	return khz ? '%.0f MHz'.format(khz / 1000) : '-';
}

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('performance'),
			L.resolveDefault(fs.exec('/usr/libexec/cpuperf-status', []), {})
		]);
	},

	render: function(data) {
		var st = parseStatus(data[1]);
		var m, s, o;

		m = new form.Map('performance', _('CPU Performance'),
			_('Frequency scaling policy for the four Cortex-A73 cores. All cores on this SoC share a single clock domain, so one setting applies to all of them.'));

		s = m.section(form.NamedSection, 'cpu', 'performance', _('Governor'));
		s.anonymous = true;

		o = s.option(form.ListValue, 'governor', _('Mode'));

		if (st.avail.length) {
			st.avail.forEach(function(g) { o.value(g, g); });
		}
		else {
			/* Helper produced nothing - cpufreq may be absent. Offer the
			 * kernel's built-in set rather than an empty dropdown, and say so
			 * below instead of pretending the read succeeded. */
			[ 'performance', 'ondemand', 'conservative', 'powersave', 'userspace' ]
				.forEach(function(g) { o.value(g, g); });
		}

		o.default = 'performance';
		o.description = Object.keys(GOV_HELP).filter(function(g) {
			return !st.avail.length || st.avail.indexOf(g) >= 0;
		}).map(function(g) {
			return '<strong>%s</strong> — %s'.format(g, GOV_HELP[g]);
		}).join('<br />');

		o = s.option(form.ListValue, 'userspace_khz', _('Fixed frequency'),
			_('Used only by the userspace governor.'));
		o.depends('governor', 'userspace');
		o.value('', _('unchanged'));
		st.freqs.forEach(function(f) { o.value(f, mhz(+f)); });

		s = m.section(form.NamedSection, 'cpu', 'performance', _('Current state'));
		s.anonymous = true;

		o = s.option(form.DummyValue, '_status');
		o.rawhtml = true;
		o.cfgvalue = function() {
			var rows = [ E('tr', { 'class': 'tr table-titles' }, [
				E('th', { 'class': 'th' }, _('Policy')),
				E('th', { 'class': 'th' }, _('Governor')),
				E('th', { 'class': 'th' }, _('Current')),
				E('th', { 'class': 'th' }, _('Min')),
				E('th', { 'class': 'th' }, _('Max'))
			]) ];

			st.policies.forEach(function(p) {
				rows.push(E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td' }, p.name),
					E('td', { 'class': 'td' }, p.governor),
					E('td', { 'class': 'td' }, mhz(p.cur)),
					E('td', { 'class': 'td' }, mhz(p.min)),
					E('td', { 'class': 'td' }, mhz(p.max))
				]));
			});

			var out = [];

			if (!st.policies.length)
				out.push(E('p', {}, E('em', {},
					_('No cpufreq policy is present — frequency scaling is not available on this kernel, and the setting above will have no effect.'))));
			else
				out.push(E('table', { 'class': 'table' }, rows));

			if (st.load)
				out.push(E('p', {}, _('Load average: %s, %s, %s').format(
					st.load[0], st.load[1], st.load[2])));

			return E('div', { 'id': 'cpuperf-status' }, out);
		};

		/* Refresh the live figures without disturbing the form the user may be
		 * editing: only the status table is replaced. */
		poll.add(L.bind(function() {
			return L.resolveDefault(fs.exec('/usr/libexec/cpuperf-status', []), {})
				.then(function(res) {
					var cur = parseStatus(res),
					    node = document.getElementById('cpuperf-status');

					if (!node)
						return;

					st.policies = cur.policies;
					st.load = cur.load;

					var tbl = node.querySelector('table');
					if (!tbl)
						return;

					var trs = tbl.querySelectorAll('tr');
					cur.policies.forEach(function(p, i) {
						var tds = trs[i + 1] ? trs[i + 1].querySelectorAll('td') : null;
						if (!tds)
							return;
						tds[1].textContent = p.governor;
						tds[2].textContent = mhz(p.cur);
						tds[3].textContent = mhz(p.min);
						tds[4].textContent = mhz(p.max);
					});

					var pl = node.querySelector('p');
					if (pl && cur.load)
						pl.textContent = _('Load average: %s, %s, %s').format(
							cur.load[0], cur.load[1], cur.load[2]);
				});
		}, this), 5);

		return m.render();
	},

	handleSaveApply: function(ev, mode) {
		return this.super('handleSaveApply', [ ev, mode ]).then(function() {
			/* Saving writes UCI; the governor only changes when the init
			 * script re-reads it. Without this the page would report success
			 * while the CPU carried on under the old policy. */
			return fs.exec('/etc/init.d/cpuperf', [ 'reload' ]);
		}).then(function() {
			ui.addNotification(null, E('p', _('Governor applied.')), 'info');
		}).catch(function(e) {
			ui.addNotification(null, E('p', _('Failed to apply governor: %s').format(e.message)), 'error');
		});
	}
});
