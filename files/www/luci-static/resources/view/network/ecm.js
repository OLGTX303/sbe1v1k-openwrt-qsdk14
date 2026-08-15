'use strict';
'require view';
'require form';
'require fs';
'require uci';
'require poll';
'require ui';

/* NSS Enhanced Connection Manager.
 *
 * ECM watches conntrack and pushes established *forwarded* flows into the
 * SoC's packet engine so they no longer cross the CPU.
 *
 * It coexists with a transparent proxy. ECM's post-routing hook bails out on
 * anything without an ingress interface -- "Locally sourced packets are not
 * processed in ECM" (ecm_ipv4.c) -- and traffic redirected into a local proxy
 * socket never reaches post-routing at all. So passwall2's legs are never
 * offloaded, while the direct/bypassed traffic around them is, which is where
 * the CPU saving comes from.
 *
 * The real limitation is narrower: once a flow is accelerated it stops being
 * re-evaluated, so a connection already established as direct keeps going
 * direct even if its destination is later added to a proxy set. New
 * connections are unaffected. */

function parseStatus(res) {
	var out = { loaded: false, modules: [], frontends: [], stopped: null,
	            conns: null, accel: null, autostart: false };

	((res || {}).stdout || '').split(/\n/).forEach(function(line) {
		var m = line.match(/^loaded (\d)$/);
		if (m) { out.loaded = (m[1] == '1'); return; }

		m = line.match(/^module (\S+) (\d+)$/);
		if (m) { out.modules.push({ name: m[1], refs: +m[2] }); return; }

		m = line.match(/^frontend (\S+)$/);
		if (m) { out.frontends.push(m[1]); return; }

		m = line.match(/^stopped (\S+) (\S+)$/);
		if (m) { out.stopped = { v4: m[1], v6: m[2] }; return; }

		m = line.match(/^conns (\d+)$/);
		if (m) { out.conns = +m[1]; return; }

		m = line.match(/^accel (\S+)$/);
		if (m) { out.accel = m[1]; return; }

		m = line.match(/^autostart (\d)$/);
		if (m) out.autostart = (m[1] == '1');
	});

	return out;
}

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('ecm'),
			L.resolveDefault(fs.exec('/usr/libexec/ecm-status', []), {})
		]);
	},

	renderStatus: function(st) {
		var out = [];

		out.push(E('p', {}, [
			E('strong', {}, _('Driver: ')),
			st.loaded
				? E('span', { 'style': 'color:#0a0' }, _('loaded'))
				: E('span', {}, _('not loaded'))
		]));

		if (st.frontends.length)
			out.push(E('p', {}, _('Active front end: %s').format(st.frontends.join(', ').toUpperCase())));

		if (st.stopped)
			out.push(E('p', {}, _('Front end halted — IPv4: %s, IPv6: %s')
				.format(st.stopped.v4 == '1' ? _('yes') : _('no'),
				        st.stopped.v6 == '1' ? _('yes') : _('no'))));

		if (st.conns != null)
			out.push(E('p', {}, _('Accelerated connections: %d').format(st.conns)));

		if (st.modules.length) {
			var rows = [ E('tr', { 'class': 'tr table-titles' }, [
				E('th', { 'class': 'th' }, _('Module')),
				E('th', { 'class': 'th' }, _('Used by'))
			]) ];

			st.modules.forEach(function(mod) {
				rows.push(E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td' }, mod.name),
					E('td', { 'class': 'td' }, '%d'.format(mod.refs))
				]));
			});

			out.push(E('table', { 'class': 'table' }, rows));
		}

		if (!st.loaded)
			out.push(E('p', { 'class': 'cbi-section-descr' },
				_('PPE and SFE acceleration continue to work without ECM — this page only controls the ECM front end.')));

		return E('div', { 'id': 'ecm-status' }, out);
	},

	render: function(data) {
		var st = parseStatus(data[1]);
		var m, s, o, self = this;

		m = new form.Map('ecm', _('NSS Connection Manager (ECM)'),
			_('Pushes established connections into the IPQ9574 hardware accelerator so they bypass the Linux forwarding path.'));

		s = m.section(form.NamedSection, 'global', 'ecm', _('Status'));
		s.anonymous = true;

		o = s.option(form.DummyValue, '_status');
		o.rawhtml = true;
		o.cfgvalue = function() { return self.renderStatus(st); };

		o = s.option(form.Button, '_toggle');
		o.title = ' ';
		o.inputtitle = st.loaded ? _('Stop ECM now') : _('Start ECM now');
		o.inputstyle = st.loaded ? 'remove' : 'apply';
		o.onclick = function() {
			return fs.exec('/etc/init.d/qca-nss-ecm', [ st.loaded ? 'stop' : 'start' ])
				.then(function() { return fs.exec('/usr/libexec/ecm-status', []); })
				.then(function(res) {
					var cur = parseStatus(res);
					ui.addNotification(null, E('p', cur.loaded
						? _('ECM started.')
						: _('ECM stopped.')), 'info');
					window.setTimeout(function() { location.reload(); }, 1200);
				})
				.catch(function(e) {
					ui.addNotification(null, E('p',
						_('Failed: %s').format(e.message)), 'error');
				});
		};

		s = m.section(form.NamedSection, 'global', 'ecm', _('Settings'));
		s.anonymous = true;

		o = s.option(form.Flag, 'autostart', _('Start at boot'),
			_('Applies from the next boot. Use the button above to start or stop it now.'));
		o.default = '1';
		o.rmempty = false;
		o.write = function(section_id, value) {
			uci.set('ecm', section_id, 'autostart', value);
			/* The vendor init owns its own rc.d symlink, so boot state is
			 * changed through enable/disable rather than a flag our code
			 * would have to re-implement. */
			return fs.exec('/etc/init.d/qca-nss-ecm',
				[ value == '1' ? 'enable' : 'disable' ]);
		};

		o = s.option(form.ListValue, 'acceleration_engine', _('Acceleration engine'),
			_('Which back end ECM programs. IPQ9574 has no NSS cores, so the NSS options do not apply to this board — PPE is the on-chip packet engine and SFE is the software fast path.'));
		o.value('auto', _('auto — let ECM choose'));
		o.value('ppe', 'PPE');
		o.value('sfe', 'SFE');
		o.value('ppe-sfe', _('PPE, fall back to SFE'));
		o.value('sfe-ppe', _('SFE, fall back to PPE'));
		o.value('nss', _('NSS (not present on IPQ9574)'));
		o.value('nss-sfe', _('NSS, fall back to SFE (not present on IPQ9574)'));
		o.default = 'auto';

		o = s.option(form.ListValue, 'ip_post_routing_hook', _('IP post-routing hook'),
			_('Registers ECM on the IP post-routing path. Disabling it stops routed traffic being offloaded.'));
		o.value('enable', _('enable'));
		o.value('disable', _('disable'));
		o.default = 'enable';

		o = s.option(form.ListValue, 'br_post_routing_hook', _('Bridge post-routing hook'),
			_('The same for bridged traffic — LAN-to-LAN and WiFi-to-LAN flows.'));
		o.value('enable', _('enable'));
		o.value('disable', _('disable'));
		o.default = 'enable';

		o = s.option(form.ListValue, 'sixth_tuple_mode', _('Sixth tuple mode'),
			_('Adds a sixth match field to the flow key so otherwise identical flows on different VLANs or virtual switch instances are kept apart.'));
		o.value('disable', _('disable'));
		o.value('vlan', 'VLAN');
		o.value('vsi', 'VSI');
		o.default = 'disable';

		s = m.section(form.NamedSection, 'global', 'ecm', _('What offload changes'));
		s.anonymous = true;

		o = s.option(form.DummyValue, '_warn');
		o.rawhtml = true;
		o.cfgvalue = function() {
			return E('div', { 'class': 'alert-message warning' }, [
				E('p', {}, _('Only forwarded traffic is offloaded. Traffic that terminates on the router — including everything a transparent proxy handles — is never accelerated, so passwall2 and ShellCrash keep working; the CPU saving comes from the direct traffic alongside them.')),
				E('p', {}, _('What an offloaded flow does bypass:')),
				E('ul', {}, [
					E('li', {}, _('QoS and SQM shaping of forwarded traffic')),
					E('li', {}, _('Per-host traffic accounting')),
					E('li', {}, _('Firewall rules that inspect packet contents')),
					E('li', {}, _('Re-routing of a connection already established — if a destination is added to a proxy set while a direct flow to it is open, that flow stays direct until it ends'))
				])
			]);
		};

		return m.render();
	},

	handleSaveApply: function(ev, mode) {
		return this.super('handleSaveApply', [ ev, mode ]).then(function() {
			/* Engine selection is only read when the driver is inserted, so a
			 * running ECM keeps the old engine until it is reloaded. Restart
			 * only if it is actually up - otherwise saving would start it,
			 * which the user did not ask for. */
			return fs.exec('/usr/libexec/ecm-status', []).then(function(res) {
				if (parseStatus(res).loaded)
					return fs.exec('/etc/init.d/qca-nss-ecm', [ 'restart' ]);
			});
		}).catch(function(e) {
			ui.addNotification(null, E('p',
				_('Saved, but applying failed: %s').format(e.message)), 'error');
		});
	}
});
