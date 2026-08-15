'use strict';
'require view';
'require poll';
'require request';
'require network';
'require ui';
'require rpc';
'require fs';
'require tools.prng as random';

/* Which of this page's tabs a frequency belongs to (2 / 5 / 6). */
function bandOf(mhz) {
	if (mhz >= 5925) return 6;
	if (mhz >= 4900) return 5;
	if (mhz >= 2400) return 2;
	return 0;
}

function chanOf(mhz) {
	if (mhz == 2484) return 14;
	if (mhz == 5935) return 2;      /* 6 GHz ch 2 sits below the regular series */
	if (mhz >= 5955) return (mhz - 5950) / 5;
	if (mhz >= 5000) return (mhz - 5000) / 5;
	if (mhz >= 2412) return (mhz - 2407) / 5;
	return 0;
}

return view.extend({
	callFrequencyList : rpc.declare({
		object: 'iwinfo',
		method: 'freqlist',
		params: [ 'device' ],
		expect: { results: [] }
	}),

	callInfo : rpc.declare({
		object: 'iwinfo',
		method: 'info',
		params: [ 'device' ],
		expect: { }
	}),

	render_signal_badge: function(signalPercent, signalValue) {
		var icon, title, value;

		if (signalPercent < 0)
			icon = L.resource('icons/signal-none.svg');
		else if (signalPercent == 0)
			icon = L.resource('icons/signal-000-000.svg');
		else if (signalPercent < 25)
			icon = L.resource('icons/signal-000-025.svg');
		else if (signalPercent < 50)
			icon = L.resource('icons/signal-025-050.svg');
		else if (signalPercent < 75)
			icon = L.resource('icons/signal-050-075.svg');
		else
			icon = L.resource('icons/signal-075-100.svg');

		value = '%d\xa0%s'.format(signalValue, _('dBm'));
		title = '%s: %d %s'.format(_('Signal'), signalValue, _('dBm'));

		return E('div', {
			'class': 'ifacebadge',
			'title': title,
			'data-signal': signalValue
		}, [
			E('img', { 'src': icon }),
			value
		]);
	},

	add_wifi_to_graph: function(chan_analysis, res, scanCache, channels, channel_width) {
		const offset_tbl = chan_analysis.offset_tbl;
		const height = chan_analysis.graph.offsetHeight - 2;
		const step = chan_analysis.col_width;
		const height_diff = (height-(height-(res.signal*-4)));

		if (scanCache[res.bssid].color == null)
			scanCache[res.bssid].color = random.derive_color(res.bssid);

		if (scanCache[res.bssid].graph == null || scanCache[res.bssid].graph === undefined) {
			const group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
			const line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
			const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
			const color = scanCache[res.bssid].color;

			line.setAttribute('style', 'fill:'+color+'4f'+';stroke:'+color+';stroke-width:0.5');
			text.setAttribute('style', 'fill:'+color+';font-size:9pt; font-family:sans-serif; text-shadow:1px 1px 1px #000');
			text.appendChild(document.createTextNode(res.ssid || res.bssid));

			group.appendChild(line);
			group.appendChild(text);

			chan_analysis.graph.firstElementChild.appendChild(group);
			scanCache[res.bssid].graph = { group : group, line : line, text : text };
		}

		channels.forEach(function(channel) {
			if (channel_width > 2) {
				if (!("main" in scanCache[res.bssid].graph)) {
					const main = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
					main.setAttribute('style', 'fill:url(#GradientVerticalCenteredBlack)');
					scanCache[res.bssid].graph.group.appendChild(main);
					chan_analysis.graph.firstElementChild.lastElementChild.appendChild(main);
					scanCache[res.bssid].graph["main"] = main;
				}
				const main_offset = offset_tbl[res.channel];
				const points = [
					(main_offset-(step*(2  )))+','+height,
					(main_offset-(step*(2-1)))+','+height_diff,
					(main_offset+(step*(2-1)))+','+height_diff,
					(main_offset+(step*(2  )))+','+height
				];
				scanCache[res.bssid].graph.main.setAttribute('points', points);
			}

			const chan_offset = offset_tbl[channel];
			const points = [
				(chan_offset-(step*(channel_width  )))+','+height,
				(chan_offset-(step*(channel_width-1)))+','+height_diff,
				(chan_offset+(step*(channel_width-1)))+','+height_diff,
				(chan_offset+(step*(channel_width  )))+','+height
			];

			scanCache[res.bssid].graph.text.setAttribute('x', offset_tbl[res.channel]-step);
			scanCache[res.bssid].graph.text.setAttribute('y', height_diff - 2);
			scanCache[res.bssid].graph.line.setAttribute('points', points);
			scanCache[res.bssid].graph.group.style.zIndex = res.signal*-1;
			scanCache[res.bssid].graph.group.style.opacity = res.stale ? '0.5' : null;
		})
	},

	create_channel_graph: function(chan_analysis, freq_tbl, band) {
		var columns = (band != 2) ? freq_tbl.length * 4 : freq_tbl.length + 3,
		    chan_graph = chan_analysis.graph,
		    G = chan_graph.firstElementChild,
		    step = (chan_graph.offsetWidth - 2) / columns,
		    curr_offset = step;

		function createGraphHLine(graph, pos, width, dash) {
			var elem = document.createElementNS('http://www.w3.org/2000/svg', 'line');
			elem.setAttribute('x1', pos);
			elem.setAttribute('y1', 0);
			elem.setAttribute('x2', pos);
			elem.setAttribute('y2', '100%');
			elem.setAttribute('style', 'stroke:black;stroke-width:'+width+';stroke-dasharray:'+dash);
			graph.appendChild(elem);
		}

		function createGraphText(graph, pos, text) {
			var elem = document.createElementNS('http://www.w3.org/2000/svg', 'text');
			elem.setAttribute('y', 15);
			elem.setAttribute('style', 'fill:#eee; font-size:9pt; font-family:sans-serif; text-shadow:1px 1px 1px #000');
			elem.setAttribute('x', pos + 5);
			elem.appendChild(document.createTextNode(text));
			graph.appendChild(elem);
		}

		chan_analysis.col_width = step;

		createGraphHLine(G,curr_offset, 0.1, 1);
		for (var i=0; i< freq_tbl.length;i++) {
			var channel = freq_tbl[i]
			chan_analysis.offset_tbl[channel] = curr_offset+step;

			if (band != 2) {
				createGraphHLine(G,curr_offset+step, 0.1, 3);
				if (channel < 100)
					createGraphText(G,curr_offset-(step/2), channel);
				else
					createGraphText(G,curr_offset-step, channel);
			} else {
				createGraphHLine(G,curr_offset+step, 0.1, 0);
				createGraphText(G,curr_offset+step, channel);
			}
			curr_offset += step;

			if ((band != 2) && freq_tbl[i+1]) {
				var next_channel = freq_tbl[i+1];
				/* Check if we are transitioning to another 5/6Ghz band range */
				if ((next_channel - channel) == 4) {
					for (var j=1; j < 4; j++) {
						chan_analysis.offset_tbl[channel+j] = curr_offset+step;
						if (j == 2)
							createGraphHLine(G,curr_offset+step, 0.1, 0);
						else
							createGraphHLine(G,curr_offset+step, 0.1, 1);
						curr_offset += step;
					}
				} else {
					chan_analysis.offset_tbl[channel+1] = curr_offset+step;
					createGraphHLine(G,curr_offset+step, 0.1, 1);
					curr_offset += step;

					chan_analysis.offset_tbl[next_channel-2] = curr_offset+step;
					createGraphHLine(G,curr_offset+step, 0.5, 0);
					curr_offset += step;

					chan_analysis.offset_tbl[next_channel-1] = curr_offset+step;
					createGraphHLine(G,curr_offset+step, 0.1, 1);
					curr_offset += step;
				}
			}
		}
		createGraphHLine(G,curr_offset+step, 0.1, 1);

		chan_analysis.tab.addEventListener('cbi-tab-active', L.bind(function(ev) {
			this.active_tab = ev.detail.tab;

			/* Refresh this tab now. The upstream "poll.start()" is a no-op
			 * whenever the loop is already running - which it is, because
			 * poll.add() starts it during render() - so the first result only
			 * appeared on the next tick of the poll interval. At the stock 5 s
			 * that was barely visible; it is not survivable at a longer one. */
			if (!this.radios[this.active_tab].loadedOnce)
				this.handleScanRefresh();
		}, this));
	},

	/* Neighbour list. The helper returns the kernel's cached BSS table at once
	 * and kicks the next sweep off in the background, so nothing here can run
	 * into LuCI's 20 s RPC deadline - which a full 2.4 + 5 + 6 GHz scan on the
	 * live AP does exceed, leaving the table blank with no error. iwinfo stays
	 * as the fallback for the very first load, when the cache is still empty. */
	callScan: function(dev) {
		return L.resolveDefault(fs.exec('/usr/libexec/sbe1v1k-wifiscan', []), null)
			.then(function(res) {
				if (res && res.code == 0 && res.stdout) {
					try {
						var list = JSON.parse(res.stdout);
						if (Array.isArray(list) && list.length)
							return list;
					}
					catch (e) {}
				}

				return L.resolveDefault(dev.getScanList(), []);
			});
	},

	handleScanRefresh: function() {
		if (!this.active_tab)
			return;

		var radio = this.radios[this.active_tab];

		return Promise.all([
			this.callScan(radio.dev),
			L.resolveDefault(this.callInfo(radio.dev.getName()), {})
		]).then(L.bind(function(data) {
			var results = data[0],
			    local_wifi = data[1],
			    table = radio.table,
			    chan_analysis = radio.graph,
			    scanCache = radio.scanCache,
			    band = radio.band;

			var rows = [];

			for (var i = 0; i < results.length; i++) {
				if (scanCache[results[i].bssid] == null)
					scanCache[results[i].bssid] = {};

				scanCache[results[i].bssid].data = results[i];
				scanCache[results[i].bssid].data.stale = false;
			}

			/* Draw the local AP on this band's graph. Prefer the MLD link, which
			 * covers all three bands; iwinfo's reply only ever describes one, so
			 * without this the 5 and 6 GHz tabs show neighbours but not us. */
			if (this.mldLinks && this.mldLinks[band])
				local_wifi = this.mldLinks[band];
			else if (band + 'g' != radio.dev.get('band'))
				local_wifi = null;

			if (local_wifi && local_wifi.bssid) {
				if (scanCache[local_wifi.bssid] == null)
					scanCache[local_wifi.bssid] = {};

				scanCache[local_wifi.bssid].data = local_wifi;

				if (chan_analysis.offset_tbl[local_wifi.channel] != null && local_wifi.center_chan1) {
					var center_channels = [local_wifi.center_chan1],
					    /* Anchored, and EHT before HT: the original /(V)*H[TE]/
					     * scans forward, so on the EHT modes this Wi-Fi 7 radio
					     * reports it matched the "HT" inside "EHT160" and left
					     * "E160", which parseInt turns into NaN and the local AP
					     * vanished from the graph. */
					    chan_width_text = local_wifi.htmode.replace(/^(EHT|VHT|HE|HT)/, ''),
					    chan_width = parseInt(chan_width_text)/10;

					if (local_wifi.center_chan2) {
						center_channels.push(local_wifi.center_chan2);
						chan_width = 8;
					}

					local_wifi.signal = -10;
					local_wifi.ssid = 'Local Interface';

					this.add_wifi_to_graph(chan_analysis, local_wifi, scanCache, center_channels, chan_width);
					rows.push([
						/* 100, not the loop's "q": that is declared further down
						 * and is still undefined here, so the local row always
						 * rendered an empty badge. */
						this.render_signal_badge(100, local_wifi.signal),
						[
							E('span', { 'style': 'color:'+scanCache[local_wifi.bssid].color }, '⬤ '),
							local_wifi.ssid
						],
						'%d'.format(local_wifi.channel),
						'%h MHz'.format(chan_width_text),
						'%h'.format(local_wifi.mode),
						'%h'.format(local_wifi.bssid)
					]);
				}
			}

			for (var k in scanCache)
				if (scanCache[k].data.stale)
					results.push(scanCache[k].data);

			results.sort(function(a, b) {
				if (a.channel - b.channel)
					return 1;

				if (a.ssid < b.ssid)
					return -1;
				else if (a.ssid > b.ssid)
					return 1;

				if (a.bssid < b.bssid)
					return -1;
				else if (a.bssid > b.bssid)
					return 1;
			});

			for (var i = 0; i < results.length; i++) {
				var res = results[i],
					qv = res.quality || 0,
					qm = res.quality_max || 0,
					q = (qv > 0 && qm > 0) ? Math.floor((100 / qm) * qv) : 0,
					s = res.stale ? 'opacity:0.5' : '',
					center_channels = [res.channel],
					chan_width = 2;

				/* Skip WiFi not supported by the current band */
				if (band != res.band)
					continue;
				if (chan_analysis.offset_tbl[res.channel] == null)
					continue;

				res.channel_width = "20 MHz";
				if (res.ht_operation != null) {
					/* Detect 40 MHz operation by looking for the presence of
					 * a secondary channel. */
					if (res.ht_operation.secondary_channel_offset == "below") {
						res.channel_width = "40 MHz";
						chan_width = 4; /* 40 MHz Channel Used */
						center_channels[0] -= 2;
					} else if (res.ht_operation.secondary_channel_offset == "above") {
						res.channel_width = "40 MHz";
						chan_width = 4; /* 40 MHz Channel Used */
						center_channels[0] += 2;
					} else {
						/* Fallback to 20 MHz due to discovery of other APs on the
						 * same channel (802.11n coexistence mechanism). */
						if (res.ht_operation.channel_width == 2040)
							res.channel_width = "20 MHz (40 MHz Intolerant)";
					}
				}

				/* if channel_width <= 40, refer to HT (above) for actual channel width,
				 * as vht_operation.channel_width == 40 really only means that the used
				 * bandwidth is <= 40 and could be 20 Mhz as well */
				if (res.vht_operation?.channel_width > 40) {
					center_channels[0] = res.vht_operation.center_freq_1;
					if (res.vht_operation.channel_width == 80) {
						chan_width = 8;
						res.channel_width = "80 MHz";

						/* If needed, adjust based on the 802.11ac Wave 2 interop workaround. */
						if (res.vht_operation.center_freq_2) {
							var diff = Math.abs(res.vht_operation.center_freq_2 -
							                    res.vht_operation.center_freq_1);

							if (diff == 8) {
								chan_width = 16;
								res.channel_width = "160 MHz";
								center_channels.push(res.vht_operation.center_freq_2);
							} else if (diff > 8) {
								chan_width = 8;
								res.channel_width = "80+80 MHz";
								center_channels.push(res.vht_operation.center_freq_2);
							}
						}
					} else if (res.vht_operation.channel_width == 8080) {
						res.channel_width = "80+80 MHz";
						chan_width = 8;
						center_channels.push(res.vht_operation.center_freq_2);
					} else if (res.vht_operation.channel_width == 160) {
						res.channel_width = "160 MHz";
						chan_width = 16;
					}
				}

				if (res.he_operation?.channel_width > 20) {
					center_channels[0] = res.he_operation.center_freq_1;
					chan_width = res.he_operation.channel_width / 10;
					switch (res.he_operation.channel_width) {
						case 40:
							res.channel_width = "40 MHz";
							break;
						case 80:
							res.channel_width = "80 MHz";
							break;
						case 160:
							res.channel_width = "160 MHz";
							center_channels.push(res.he_operation.center_freq_2);
							break;
					}
				}

				if (res.eht_operation?.channel_width == 320) {
					chan_width = 32;
					res.channel_width = "320 MHz";
					center_channels.push(res.eht_operation.center_freq_2);
				}

				this.add_wifi_to_graph(chan_analysis, res, scanCache, center_channels, chan_width);

				rows.push([
					E('span', { 'style': s }, this.render_signal_badge(q, res.signal)),
					E('span', { 'style': s }, [
						E('span', { 'style': 'color:'+scanCache[results[i].bssid].color }, '⬤ '),
						(res.ssid != null) ? '%h'.format(res.ssid) : E('em', _('hidden'))
					]),
					E('span', { 'style': s }, '%d'.format(res.channel)),
					E('span', { 'style': s }, '%h'.format(res.channel_width)),
					E('span', { 'style': s }, '%h'.format(res.mode)),
					E('span', { 'style': s }, '%h'.format(res.bssid))
				]);

				scanCache[results[i].bssid].data.stale = true;
			}

			cbi_update_table(table, rows);

			if (!radio.loadedOnce) {
				radio.loadedOnce = true;
				poll.stop();
			}
		}, this))
	},

	radios : {},

	loadSVG : function(src) {
		return request.get(src).then(function(response) {
			if (!response.ok)
				throw new Error(response.statusText);

			return E('div', {
				'id': 'channel_graph',
				'style': 'width:100%;height:400px;border:1px solid #000;background:#fff'
			}, E(response.text()));
		});
	},

	load: function() {
		return Promise.all([
			this.loadSVG(L.resource('svg/channel_analysis.svg')),
			network.getWifiDevices().then(L.bind(function(data) {
				var tasks = [], ret = [];

				for (var i = 0; i < data.length; i++) {
					ret[data[i].getName()] = { dev : data[i] };

					tasks.push(this.callFrequencyList(data[i].getName())
					.then(L.bind(function(radio, data) {
						ret[radio.getName()].freq = data;
					}, this, data[i])));
				}

				return Promise.all(tasks).then(function() { return ret; })
			}, this)),

			/* Per-link state of the MLD. iwinfo "info" describes one BSS, so on
			 * an MLO AP it reports a single link and the local interface would
			 * be missing from the other two bands' graphs - the one marker that
			 * makes this page useful, since a radio does not hear its own
			 * beacons in its own scan. Falls back to iwinfo when absent. */
			L.resolveDefault(fs.exec('/usr/libexec/sbe1v1k-wifilinks', []), {})
		]);
	},

	/* Local AP per band, keyed 2 / 5 / 6, built from the helper's records. */
	parseMldLinks: function(res) {
		var freq = {}, ctr = {}, addr = {}, width = {}, out = {};

		((res || {}).stdout || '').split(/\n/).forEach(function(line) {
			var m = line.match(/^link (\d+) (\S+) (\S+) (\S+) (\S+)$/);
			if (m) {
				addr[m[1]] = m[2];
				freq[m[1]] = parseInt(m[3], 10) || 0;
				width[m[1]] = parseInt(m[4], 10) || 0;
				return;
			}
			m = line.match(/^linkc (\d+) (\S+)$/);
			if (m) ctr[m[1]] = parseInt(m[2], 10) || 0;
		});

		for (var id in freq) {
			var b = bandOf(freq[id]);
			if (!b || !ctr[id] || !width[id])
				continue;

			/* Shaped like an iwinfo "info" reply so the existing local-interface
			 * path above consumes it unchanged; htmode only has to survive that
			 * path's prefix strip to yield the width in MHz. */
			out[b] = {
				bssid: addr[id],
				ssid: 'Local Interface',
				mode: 'Master',
				signal: -10,
				channel: chanOf(freq[id]),
				center_chan1: chanOf(ctr[id]),
				htmode: 'EHT' + width[id]
			};
		}

		return out;
	},

	render: function(data) {
		var svg = data[0],
		    wifiDevs = data[1];

		this.mldLinks = this.parseMldLinks(data[2]);

		var h2 = E('div', {'class' : 'cbi-title-section'}, [
			E('h2', {'class': 'cbi-title-field'}, [ _('Channel Analysis') ]),
			E('div', {'class': 'cbi-title-buttons'  }, [
				E('button', {
					'class': 'cbi-button cbi-button-edit',
					'click': ui.createHandlerFn(this, 'handleScanRefresh')
				}, [ _('Refresh Channels') ])])
			]);

		var tabs = E('div', {}, E('div'));

		for (var ifname in wifiDevs) {
			var bands = {
				[2] : { title: '2.4GHz', channels: [] },
				[5] : { title: '5GHz', channels: [] },
				[6] : { title: '6GHz', channels: [] },
			};

			/* Restrict this device to the band it actually drives.
			 *
			 * ath12k registers a single multi-radio wiphy (phy00) carrying
			 * 2.4/5/6 GHz as radio indices, which is what lets the three bands
			 * form one MLD. Every wifi-device section - radio0_band0..band2 -
			 * therefore resolves to the same phy, and iwinfo has no notion of a
			 * radio index: its freqlist is a plain NL80211_CMD_GET_WIPHY, so it
			 * returns the whole wiphy's channels (2.4 + 5 + 6) for each section
			 * alike. Unfiltered, the loop below would build a 2.4, a 5 and a
			 * 6 GHz tab per device - nine tabs where three are meant, six of
			 * them showing a band the device does not own, each one polling its
			 * own full-wiphy scan.
			 *
			 * The band is taken from UCI because that is the only place the
			 * radio index is recorded (option band / option radio, written by
			 * mac80211.uc from board.json). Devices without it fall through
			 * unfiltered, which is the upstream behaviour for single-band phys. */
			var devBand = { '2g': 2, '5g': 5, '6g': 6 }[wifiDevs[ifname].dev.get('band') || ''];

			/* Split FrequencyList in Bands */
			wifiDevs[ifname].freq.forEach(function(freq) {
				if (bands[freq.band])
					bands[freq.band].channels.push(freq.channel);
			});

			for (var band in bands) {
				if (bands[band].channels.length == 0)
					continue;

				if (devBand && band != devBand)
					continue;

				var csvg = svg.cloneNode(true),
				table = E('table', { 'class': 'table' }, [
					E('tr', { 'class': 'tr table-titles' }, [
						E('th', { 'class': 'th col-2 middle center' }, _('Signal')),
						E('th', { 'class': 'th col-4 middle left' }, _('SSID')),
						E('th', { 'class': 'th col-2 middle center hide-xs' }, _('Channel')),
						E('th', { 'class': 'th col-3 middle left' }, _('Channel Width')),
						E('th', { 'class': 'th col-2 middle left hide-xs' }, _('Mode')),
						E('th', { 'class': 'th col-3 middle left hide-xs' }, _('BSSID'))
					])
				]),
				tab = E('div', { 'data-tab': ifname+band, 'data-tab-title': ifname+' ('+bands[band].title+')' },
						[E('br'),csvg,E('br'),table,E('br')]),
				graph_data = {
					graph: csvg,
					offset_tbl: {},
					col_width: 0,
					tab: tab,
				};

				this.radios[ifname+band] = {
					dev: wifiDevs[ifname].dev,
					band: band,
					graph: graph_data,
					table: table,
					scanCache: {},
					loadedOnce: false,
				};

				cbi_update_table(table, [], E('em', { class: 'spinning' }, _('Starting wireless scan...')));

				tabs.firstElementChild.appendChild(tab)

				requestAnimationFrame(L.bind(this.create_channel_graph, this, graph_data, bands[band].channels, band));
			}
		}

		ui.tabs.initTabGroup(tabs.firstElementChild.childNodes);

		this.pollFn = L.bind(this.handleScanRefresh, this);

		/* 15 s. Each tick now only reads the cached BSS table and asks the
		 * driver to start one sweep, so this no longer keeps a back-to-back
		 * off-channel scan running on the live AP the way the stock 5 s would,
		 * while still refreshing often enough to feel responsive. */
		poll.add(this.pollFn, 15);

		return E('div', {}, [h2, tabs]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
