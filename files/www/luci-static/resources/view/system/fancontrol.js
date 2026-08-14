'use strict';
'require view';
'require form';
'require fs';
'require poll';
'require ui';
'require uci';

/* Sensors come from a dedicated read-only helper rather than from a generic
   shell: the page's ACL grants exec on exactly that one script, so holding this
   ACL cannot be turned into arbitrary root command execution. */
function readSensors() {
	return fs.exec('/usr/libexec/fanctl-status', []).then(function(res) {
		var zones = [], pwm = null;

		(res.stdout || '').split(/\n/).forEach(function(line) {
			var m = line.trim().match(/^zone\s+(\S+)\s+(-?\d+)$/);
			if (m) {
				zones.push({ type: m[1], temp: parseInt(m[2], 10) / 1000 });
				return;
			}
			m = line.trim().match(/^pwm\s+(\d+)$/);
			if (m)
				pwm = parseInt(m[1], 10);
		});

		return { zones: zones, pwm: pwm };
	}).catch(function() {
		return { zones: [], pwm: null };
	});
}

var SVGNS = 'http://www.w3.org/2000/svg';

/* LuCI's E() goes through document.createElement, which puts SVG tags in the
   XHTML namespace and renders nothing. SVG children need createElementNS. */
function S(tag, attrs, children) {
	var el = document.createElementNS(SVGNS, tag);
	for (var k in (attrs || {}))
		if (attrs[k] !== null && attrs[k] !== undefined)
			el.setAttribute(k, attrs[k]);
	(Array.isArray(children) ? children : (children != null ? [children] : []))
		.forEach(function(c) {
			el.appendChild(c instanceof Node ? c : document.createTextNode('' + c));
		});
	return el;
}

/* Geometry of the plot area inside the SVG viewBox. */
var VW = 660, VH = 330, PAD_L = 52, PAD_R = 18, PAD_T = 16, PAD_B = 42;
var PW = VW - PAD_L - PAD_R, PH = VH - PAD_T - PAD_B;
var TMAX = 100;

function xOf(t) { return PAD_L + (Math.max(0, Math.min(TMAX, t)) / TMAX) * PW; }
function yOf(p) { return PAD_T + (1 - Math.max(0, Math.min(100, p)) / 100) * PH; }
function tOf(x) { return Math.max(0, Math.min(TMAX, ((x - PAD_L) / PW) * TMAX)); }
function pOf(y) { return Math.max(0, Math.min(100, (1 - (y - PAD_T) / PH) * 100)); }

/* Evaluate the curve exactly the way the daemon does, so what is drawn is what
   runs: flat at the floor below the first point, flat at the last point's value
   above it, and linear / smoothstep / stepped in between. */
function evalCurve(points, curveType, floorPct, t) {
	if (!points.length)
		return floorPct;
	if (t < points[0].t)
		return floorPct;

	for (var i = 0; i < points.length; i++) {
		if (t < points[i].t) {
			var a = points[i - 1], b = points[i];
			if (!a)
				return floorPct;
			if (b.t === a.t)
				return b.p;
			var u = (t - a.t) / (b.t - a.t);
			if (curveType === 'stepped')
				return a.p;
			if (curveType === 'smooth')
				u = u * u * (3 - 2 * u);
			return a.p + (b.p - a.p) * u;
		}
	}
	return points[points.length - 1].p;
}

function curvePath(points, curveType, floorPct, coarse) {
	if (!points.length)
		return '';

	var d = [], i;

	if (curveType === 'stepped') {
		d.push('M' + xOf(0) + ',' + yOf(floorPct));
		d.push('L' + xOf(points[0].t) + ',' + yOf(floorPct));
		for (i = 0; i < points.length; i++) {
			d.push('L' + xOf(points[i].t) + ',' + yOf(points[i].p));
			var nx = (i + 1 < points.length) ? points[i + 1].t : TMAX;
			d.push('L' + xOf(nx) + ',' + yOf(points[i].p));
		}
		return d.join(' ');
	}

	/* Sample so smooth and linear are drawn from the same evaluator the daemon
	   uses - no separate spline that could disagree with the applied curve.
	   Linear needs no sampling at all, and while dragging a coarser step keeps
	   each frame cheap. */
	if (curveType !== 'smooth') {
		d.push('M' + xOf(0) + ',' + yOf(floorPct));
		d.push('L' + xOf(points[0].t) + ',' + yOf(floorPct));
		for (i = 0; i < points.length; i++)
			d.push('L' + xOf(points[i].t).toFixed(2) + ',' + yOf(points[i].p).toFixed(2));
		d.push('L' + xOf(TMAX) + ',' + yOf(points[points.length - 1].p));
		return d.join(' ');
	}

	var step = coarse ? 2 : 0.5, first = true;
	for (var t = 0; t <= TMAX + 0.001; t += step) {
		var y = yOf(evalCurve(points, curveType, floorPct, t));
		d.push((first ? 'M' : 'L') + xOf(t).toFixed(2) + ',' + y.toFixed(2));
		first = false;
	}
	return d.join(' ');
}

var PRESETS = {
	silent:      [ { t: 45, p: 15 }, { t: 65, p: 35 }, { t: 80, p: 70 }, { t: 90, p: 100 } ],
	balanced:    [ { t: 40, p: 15 }, { t: 50, p: 28 }, { t: 65, p: 50 }, { t: 80, p: 100 } ],
	performance: [ { t: 35, p: 30 }, { t: 50, p: 55 }, { t: 65, p: 80 }, { t: 75, p: 100 } ]
};

return view.extend({
	load: function() {
		return Promise.all([ readSensors(), uci.load('fancontrol') ]);
	},

	render: function(data) {
		var self = this;
		var sensors = data[0];

		var minPwm  = parseInt(uci.get('fancontrol', 'settings', 'min_pwm') || '36', 10);
		var maxPwm  = parseInt(uci.get('fancontrol', 'settings', 'max_pwm') || '255', 10);
		var floorPct = Math.round(minPwm * 100 / 255);

		var state = {
			curveType: uci.get('fancontrol', 'settings', 'curve_type') || 'linear',
			zone: uci.get('fancontrol', 'settings', 'zone') || 'top-glue-thermal',
			points: [],
			live: { temp: null, pwm: sensors.pwm },
			dirty: false
		};

		/* Load the stored curve, converting PWM 0-255 to percent for display. */
		uci.sections('fancontrol', 'point').forEach(function(s) {
			var t = parseInt(s.temp, 10), p = parseInt(s.pwm, 10);
			if (!isNaN(t) && !isNaN(p))
				state.points.push({ t: t, p: Math.round(p * 100 / 255) });
		});
		state.points.sort(function(a, b) { return a.t - b.t; });
		if (!state.points.length)
			state.points = PRESETS.balanced.map(function(p) { return { t: p.t, p: p.p }; });

		/* ---- SVG scaffold ------------------------------------------------ */
		var gGrid   = S('g'),
		    gCurve  = S('g'),
		    gPoints = S('g'),
		    gLive   = S('g');

		var pathCurve = S('path', {
			'fill': 'none', 'stroke': 'currentColor', 'stroke-width': '2.5',
			'stroke-linejoin': 'round', 'stroke-linecap': 'round',
			'class': 'fc-curve'
		});
		gCurve.appendChild(pathCurve);

		var svg = S('svg', {
			'viewBox': '0 0 ' + VW + ' ' + VH,
			'class': 'fc-svg',
			'preserveAspectRatio': 'xMidYMid meet',
			'style': 'width:100%;height:auto;max-height:420px;touch-action:none;cursor:crosshair'
		}, [ gGrid, gCurve, gLive, gPoints ]);

		var tip = E('div', {
			'class': 'fc-tip',
			'style': 'position:absolute;display:none;pointer-events:none;padding:2px 8px;' +
			         'border-radius:4px;font-size:12px;white-space:nowrap;' +
			         'background:rgba(0,0,0,.78);color:#fff;transform:translate(-50%,-140%)'
		}, '');

		var wrap = E('div', { 'style': 'position:relative' }, [ svg, tip ]);

		function drawGrid() {
			while (gGrid.firstChild) gGrid.removeChild(gGrid.firstChild);

			[0, 25, 50, 75, 100].forEach(function(p) {
				gGrid.appendChild(S('line', {
					'x1': PAD_L, 'y1': yOf(p), 'x2': PAD_L + PW, 'y2': yOf(p),
					'stroke': 'currentColor', 'stroke-opacity': p === 0 ? '.45' : '.15'
				}));
				gGrid.appendChild(S('text', {
					'x': PAD_L - 8, 'y': yOf(p) + 4, 'text-anchor': 'end',
					'font-size': '11', 'fill': 'currentColor', 'fill-opacity': '.7'
				}, p + '%'));
			});

			for (var t = 0; t <= TMAX; t += 20) {
				gGrid.appendChild(S('line', {
					'x1': xOf(t), 'y1': PAD_T, 'x2': xOf(t), 'y2': PAD_T + PH,
					'stroke': 'currentColor', 'stroke-opacity': t === 0 ? '.45' : '.15'
				}));
				gGrid.appendChild(S('text', {
					'x': xOf(t), 'y': PAD_T + PH + 18, 'text-anchor': 'middle',
					'font-size': '11', 'fill': 'currentColor', 'fill-opacity': '.7'
				}, t + '°C'));
			}

			/* Minimum-PWM floor, so it is obvious the fan never goes below it. */
			gGrid.appendChild(S('line', {
				'x1': PAD_L, 'y1': yOf(floorPct), 'x2': PAD_L + PW, 'y2': yOf(floorPct),
				'stroke': 'currentColor', 'stroke-opacity': '.5',
				'stroke-dasharray': '5 4'
			}));

			gGrid.appendChild(S('text', {
				'x': PAD_L + PW / 2, 'y': VH - 6, 'text-anchor': 'middle',
				'font-size': '12', 'fill': 'currentColor', 'fill-opacity': '.8'
			}, _('Temperature')));
			gGrid.appendChild(S('text', {
				'x': 12, 'y': PAD_T + PH / 2, 'text-anchor': 'middle',
				'font-size': '12', 'fill': 'currentColor', 'fill-opacity': '.8',
				'transform': 'rotate(-90 12 ' + (PAD_T + PH / 2) + ')'
			}, _('Fan Speed')));
		}

		function drawLive() {
			while (gLive.firstChild) gLive.removeChild(gLive.firstChild);
			if (state.live.temp === null)
				return;

			var x = xOf(state.live.temp);
			gLive.appendChild(S('line', {
				'x1': x, 'y1': PAD_T, 'x2': x, 'y2': PAD_T + PH,
				'stroke': '#e2803c', 'stroke-width': '1.5', 'stroke-dasharray': '4 3'
			}));
			gLive.appendChild(S('text', {
				'x': Math.min(x + 6, PAD_L + PW - 4), 'y': PAD_T + 12,
				'font-size': '11', 'fill': '#e2803c',
				'text-anchor': x > PAD_L + PW - 70 ? 'end' : 'start'
			}, '%.1f °C'.format(state.live.temp)));

			if (state.live.pwm !== null) {
				gLive.appendChild(S('circle', {
					'cx': x, 'cy': yOf(state.live.pwm * 100 / 255), 'r': 4,
					'fill': '#e2803c'
				}));
			}
		}

		var dragIdx = -1, dragRect = null, rafPending = false;

		function showTip(i, clientX, clientY) {
			var p = state.points[i];
			tip.textContent = '%d°C · %d%%'.format(Math.round(p.t), Math.round(p.p));
			var r = wrap.getBoundingClientRect();
			tip.style.left = (clientX - r.left) + 'px';
			tip.style.top  = (clientY - r.top) + 'px';
			tip.style.display = '';
		}

		function hideTip() { tip.style.display = 'none'; }

		function drawPoints() {
			while (gPoints.firstChild) gPoints.removeChild(gPoints.firstChild);

			state.points.forEach(function(pt, i) {
				var c = S('circle', {
					'cx': xOf(pt.t), 'cy': yOf(pt.p), 'r': 7,
					'fill': '#fff', 'stroke': 'currentColor', 'stroke-width': '2.5',
					'class': 'fc-pt', 'style': 'cursor:grab',
					'data-idx': i
				});

				c.addEventListener('pointerdown', function(ev) {
					ev.preventDefault();
					ev.stopPropagation();
					dragIdx = i;
					dragRect = svg.getBoundingClientRect();
					c.setPointerCapture(ev.pointerId);
					c.style.cursor = 'grabbing';
					showTip(i, ev.clientX, ev.clientY);
				});

				c.addEventListener('pointermove', function(ev) {
					if (dragIdx !== i) return;
					ev.preventDefault();

					/* Cache the rect for the duration of the drag:
					   getBoundingClientRect() forces layout, and calling it on
					   every move event is a large part of the stutter. */
					var r = dragRect || (dragRect = svg.getBoundingClientRect());
					var sx = (ev.clientX - r.left) * (VW / r.width);
					var sy = (ev.clientY - r.top) * (VH / r.height);

					var t = Math.round(tOf(sx));
					var p = Math.round(pOf(sy));

					/* Keep points ordered and distinct so the curve stays a
					   function of temperature. */
					var lo = (i > 0) ? state.points[i - 1].t + 1 : 0;
					var hi = (i < state.points.length - 1) ? state.points[i + 1].t - 1 : TMAX;
					state.points[i] = { t: Math.max(lo, Math.min(hi, t)), p: p };

					showTip(i, ev.clientX, ev.clientY);

					/* Coalesce to one repaint per frame - pointermove can fire
					   far more often than the display refreshes. */
					if (rafPending) return;
					rafPending = true;
					requestAnimationFrame(function() {
						rafPending = false;
						redrawDrag(i);
					});
				});

				function endDrag(ev) {
					if (dragIdx !== i) return;
					dragIdx = -1;
					dragRect = null;
					c.style.cursor = 'grab';
					try { c.releasePointerCapture(ev.pointerId); } catch (e) {}
					hideTip();
					/* Settle: mark dirty once for the whole gesture and redraw
					   at full resolution. */
					markDirty();
					redraw();
				}
				c.addEventListener('pointerup', endDrag);
				c.addEventListener('pointercancel', endDrag);

				c.addEventListener('pointerenter', function(ev) {
					if (dragIdx < 0) showTip(i, ev.clientX, ev.clientY);
				});
				c.addEventListener('pointerleave', function() {
					if (dragIdx < 0) hideTip();
				});

				/* Double click removes, as long as two points remain. */
				c.addEventListener('dblclick', function(ev) {
					ev.preventDefault();
					ev.stopPropagation();
					if (state.points.length <= 2) {
						ui.addNotification(null,
							E('p', _('A curve needs at least two points.')), 'warning');
						return;
					}
					state.points.splice(i, 1);
					markDirty();
					redraw();
				});

				gPoints.appendChild(c);
			});
		}

		/* Click on empty plot area adds a point there. */
		svg.addEventListener('dblclick', function(ev) {
			var r = svg.getBoundingClientRect();
			var sx = (ev.clientX - r.left) * (VW / r.width);
			var sy = (ev.clientY - r.top) * (VH / r.height);
			if (sx < PAD_L || sx > PAD_L + PW || sy < PAD_T || sy > PAD_T + PH)
				return;

			var t = Math.round(tOf(sx)), p = Math.round(pOf(sy));
			if (state.points.some(function(q) { return q.t === t; }))
				return;

			state.points.push({ t: t, p: p });
			state.points.sort(function(a, b) { return a.t - b.t; });
			markDirty();
			redraw();
		});

		/* Full rebuild: only for add/remove/preset/type changes. */
		function redraw() {
			pathCurve.setAttribute('d', curvePath(state.points, state.curveType, floorPct));
			drawPoints();
			drawLive();
		}

		/* Drag-time update. Rebuilding all the circles and re-binding their
		   listeners on every pointermove is what made dragging stutter; here
		   only the moved circle and the path are touched. */
		function redrawDrag(i) {
			pathCurve.setAttribute('d', curvePath(state.points, state.curveType, floorPct, true));
			var c = gPoints.childNodes[i];
			if (c) {
				c.setAttribute('cx', xOf(state.points[i].t));
				c.setAttribute('cy', yOf(state.points[i].p));
			}
		}

		/* ---- controls ---------------------------------------------------- */
		var selSensor = E('select', { 'class': 'cbi-input-select' });
		var zoneNames = sensors.zones.map(function(z) { return z.type; });
		if (zoneNames.indexOf(state.zone) < 0)
			zoneNames.unshift(state.zone);
		zoneNames.forEach(function(n) {
			selSensor.appendChild(E('option', { 'value': n, 'selected': n === state.zone ? '' : null }, n));
		});
		selSensor.addEventListener('change', function() {
			state.zone = selSensor.value;
			markDirty();
		});

		var selPreset = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { 'value': '' }, _('Custom')),
			E('option', { 'value': 'silent' }, _('Silent')),
			E('option', { 'value': 'balanced' }, _('Balanced')),
			E('option', { 'value': 'performance' }, _('Performance'))
		]);
		selPreset.addEventListener('change', function() {
			var p = PRESETS[selPreset.value];
			if (!p) return;
			state.points = p.map(function(q) { return { t: q.t, p: q.p }; });
			markDirty();
			redraw();
		});

		var typeBtns = {};
		function setType(t) {
			state.curveType = t;
			for (var k in typeBtns)
				typeBtns[k].className = 'btn' + (k === t ? ' cbi-button-action important' : '');
			markDirty();
			redraw();
		}
		var typeBar = E('div', { 'class': 'fc-seg', 'style': 'display:inline-flex;gap:4px' },
			['smooth', 'linear', 'stepped'].map(function(t) {
				var b = E('button', { 'class': 'btn', 'type': 'button' },
					t === 'smooth' ? _('Smooth') : t === 'linear' ? _('Linear') : _('Stepped'));
				b.addEventListener('click', function(ev) { ev.preventDefault(); setType(t); });
				typeBtns[t] = b;
				return b;
			}));

		var dirtyBadge = E('span', {
			'style': 'margin-left:.6em;color:#e2803c;font-weight:bold;display:none'
		}, _('unsaved changes'));

		function markDirty() {
			state.dirty = true;
			dirtyBadge.style.display = '';
			selPreset.value = '';
		}

		/* ---- apply ------------------------------------------------------- */
		var btnApply = E('button', { 'class': 'btn cbi-button-apply' }, _('Apply'));
		var btnRevert = E('button', { 'class': 'btn' }, _('Revert'));

		btnRevert.addEventListener('click', function(ev) {
			ev.preventDefault();
			window.location.reload();
		});

		btnApply.addEventListener('click', function(ev) {
			ev.preventDefault();
			btnApply.disabled = true;
			btnApply.textContent = _('Applying…');

			/* Push the Advanced form's fields into uci first: this page
			   suppresses LuCI's own Save/Apply footer, so this button is the
			   only thing that commits them. */
			m.save(null, true);

			/* Replace the stored curve wholesale - editing in place would leave
			   orphaned point sections behind when the count shrinks. */
			uci.sections('fancontrol', 'point').forEach(function(s) {
				uci.remove('fancontrol', s['.name']);
			});
			state.points.forEach(function(p) {
				var sid = uci.add('fancontrol', 'point');
				uci.set('fancontrol', sid, 'temp', String(Math.round(p.t)));
				uci.set('fancontrol', sid, 'pwm',
					String(Math.max(0, Math.min(255, Math.round(p.p * 255 / 100)))));
			});

			uci.set('fancontrol', 'settings', 'curve_type', state.curveType);
			uci.set('fancontrol', 'settings', 'zone', state.zone);
			/* A curve is meaningless unless the daemon is actually driving the
			   fan, so applying one switches the mode over. */
			uci.set('fancontrol', 'settings', 'mode', 'curve');
			uci.set('fancontrol', 'settings', 'enabled', '1');

			uci.save()
				.then(function() { return uci.apply(); })
				/* uci.apply() fires the procd reload trigger, but restart
				   explicitly so a new curve is guaranteed to be live when this
				   button finishes rather than at some later trigger. */
				.then(function() { return fs.exec('/etc/init.d/fancontrol', ['restart']); })
				.then(function() { return readSensors(); })
				.then(function(d) {
					state.live.pwm = d.pwm;
					state.dirty = false;
					dirtyBadge.style.display = 'none';
					redraw();
					ui.addNotification(null, E('p', _('Fan curve applied and the service restarted.')), 'info');
				})
				.catch(function(e) {
					ui.addNotification(null, E('p', _('Failed to apply: %s').format(e.message || e)), 'error');
				})
				.finally(function() {
					btnApply.disabled = false;
					btnApply.textContent = _('Apply');
				});
		});

		/* ---- advanced settings ------------------------------------------- */
		var m = new form.Map('fancontrol', null,
			_('The kernel thermal zone stays armed as a safety net whatever is set here, so the board is still protected if this service stops. The daemon also forces full speed at or above the critical temperature, or if the temperature cannot be read at all.'));

		var s = m.section(form.NamedSection, 'settings', 'fancontrol', _('Advanced'));
		s.anonymous = true;

		var o = s.option(form.Flag, 'enabled', _('Enable'));
		o.default = '1';
		o.rmempty = false;

		o = s.option(form.ListValue, 'mode', _('Mode'),
			_('In <em>Automatic</em> mode the kernel thermal zone drives the fan from the device-tree trip points and the curve above is ignored.'));
		o.value('auto', _('Automatic (kernel thermal zone)'));
		o.value('curve', _('Custom curve'));
		o.default = 'auto';

		o = s.option(form.Value, 'poll', _('Poll interval'), _('Seconds between temperature samples.'));
		o.datatype = 'range(1,60)';
		o.default = '5';

		o = s.option(form.Value, 'hysteresis', _('Hysteresis'),
			_('Only slow the fan down after the temperature has fallen this many °C, to stop it oscillating around a curve point.'));
		o.datatype = 'range(0,20)';
		o.default = '3';

		o = s.option(form.Value, 'min_pwm', _('Minimum PWM'),
			_('0-255. The stock fan needs about 36 to spin up reliably; 0 stops it completely. Shown as the dashed floor on the graph.'));
		o.datatype = 'range(0,255)';
		o.default = '36';

		o = s.option(form.Value, 'max_pwm', _('Maximum PWM'), _('0-255.'));
		o.datatype = 'range(0,255)';
		o.default = '255';

		o = s.option(form.Value, 'critical_temp', _('Critical temperature'),
			_('At or above this temperature, and whenever the temperature cannot be read, the fan is forced to maximum regardless of the curve.'));
		o.datatype = 'range(40,120)';
		o.default = '95';

		/* ---- live polling ------------------------------------------------ */
		var readout = E('span', { 'style': 'font-weight:bold' }, _('reading…'));

		poll.add(function() {
			return readSensors().then(function(d) {
				var z = d.zones.filter(function(x) { return x.type === state.zone; })[0] || d.zones[0];
				state.live.temp = z ? z.temp : null;
				state.live.pwm = d.pwm;
				drawLive();
				readout.textContent = (z ? '%.1f °C'.format(z.temp) : _('n/a')) + '  ·  ' +
					(d.pwm !== null ? '%d%% (PWM %d)'.format(Math.round(d.pwm * 100 / 255), d.pwm)
					                : _('no pwm-fan device'));
			});
		}, 5);

		drawGrid();
		redraw();

		var head = E('div', {
			'style': 'display:flex;flex-wrap:wrap;gap:1.2em;align-items:flex-end;margin-bottom:1em'
		}, [
			E('div', {}, [
				E('label', { 'style': 'display:block;font-size:11px;opacity:.75;text-transform:uppercase' },
					_('Temperature sensor')),
				selSensor
			]),
			E('div', {}, [
				E('label', { 'style': 'display:block;font-size:11px;opacity:.75;text-transform:uppercase' },
					_('Preset')),
				selPreset
			]),
			E('div', {}, [
				E('label', { 'style': 'display:block;font-size:11px;opacity:.75;text-transform:uppercase' },
					_('Curve type')),
				typeBar
			]),
			E('div', { 'style': 'margin-left:auto;text-align:right' }, [
				E('label', { 'style': 'display:block;font-size:11px;opacity:.75;text-transform:uppercase' },
					_('Now')),
				readout
			])
		]);

		return m.render().then(function(mapEl) {
			return E('div', {}, [
				E('h2', {}, _('Fan Control')),
				E('div', { 'class': 'cbi-section' }, [
					E('h3', {}, [ _('Fan Curve'), dirtyBadge ]),
					E('p', { 'class': 'cbi-section-descr' },
						_('Drag a point to move it. Double-click the graph to add a point, double-click a point to remove it. The drawn curve is evaluated exactly as the daemon evaluates it.')),
					head,
					wrap,
					E('div', { 'style': 'margin-top:1em;display:flex;gap:.6em;justify-content:flex-end' },
						[ btnRevert, btnApply ])
				]),
				mapEl
			]);
		});
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
