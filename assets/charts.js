/* ==========================================================================
   蝶迹 · charts.js
   Dependency-free responsive SVG trend chart with reference band + tooltip.
   ========================================================================== */
(function () {
  'use strict';

  window.JK = window.JK || {};
  let chartCounter = 0;

  const { formatEntry, formatEntryRange, formatDate, weekdayCN, fromDateKey, pad } = window.JK.utils;
  const { compareEntries, sameReference, statusCopy, statusTone } = window.JK.model;
  const { INDICATORS } = window.JK.const;

  function escapeHTML(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
  }

  function niceStep(rawStep) {
    const exponent = Math.floor(Math.log10(rawStep));
    const fraction = rawStep / Math.pow(10, exponent);
    let niceFraction;
    if (fraction <= 1) niceFraction = 1;
    else if (fraction <= 2) niceFraction = 2;
    else if (fraction <= 2.5) niceFraction = 2.5;
    else if (fraction <= 5) niceFraction = 5;
    else niceFraction = 10;
    return niceFraction * Math.pow(10, exponent);
  }

  function buildYScale(min, max, tickTarget, floorZero) {
    if (!Number.isFinite(min) || !Number.isFinite(max)) return { min: 0, max: 1, ticks: [0, 1] };
    if (Math.abs(max - min) < 1e-9) {
      const base = Math.abs(max) || 1;
      min = min - base * 0.25;
      max = max + base * 0.25;
    }
    const padding = (max - min) * 0.13;
    min -= padding;
    max += padding;
    if (floorZero && min < 0) min = 0;
    const target = tickTarget || 4;
    const step = niceStep((max - min) / target);
    let niceMin = Math.floor(min / step) * step;
    const niceMax = Math.ceil(max / step) * step;
    if (floorZero) niceMin = Math.max(0, niceMin);
    const ticks = [];
    for (let i = 0; i <= target + 3; i++) {
      const value = niceMin + i * step;
      if (value > niceMax + step * 0.001) break;
      ticks.push(Number(value.toPrecision(12)));
    }
    return { min: niceMin, max: niceMax, ticks };
  }

  function formatTick(value) {
    const str = String(value);
    return str.length <= 6 ? str : value.toExponential(1).replace('e+', 'e');
  }

  function xLabel(date, spanDays) {
    const d = fromDateKey(date);
    if (!d) return '';
    if (spanDays > 400) return `${String(d.getFullYear()).slice(2)}.${pad(d.getMonth() + 1)}`;
    return `${pad(d.getMonth() + 1)}.${pad(d.getDate())}`;
  }

  function tooltipStatusCopy(point) {
    return statusCopy(point.status, point.key);
  }

  function mountLineChart(container, config) {
    if (!container) return null;
    let observer = null;
    let destroyed = false;
    let currentWidth = 0;
    let frame = null;
    let activeIndex = -1;

    function destroy() {
      destroyed = true;
      if (frame) cancelAnimationFrame(frame);
      if (observer) observer.disconnect();
    }

    function draw() {
      if (destroyed || !container.isConnected) return;
      const width = Math.floor(container.clientWidth);
      if (!width || width < 20) return;
      const compact = Boolean(config.compact);
      const theme = config.variant === 'dark' ? 'dark' : 'light';
      const height = config.height || (compact ? 180 : 330);
      const points = (config.points || []).map((point) => ({ ...config.reference, ...point }))
        .sort((a, b) => a.date.localeCompare(b.date));
      const indicator = INDICATORS[config.indicator] || {};
      const accent = config.color || (theme === 'dark' ? '#b9dccc' : indicator.color || '#2f7464');
      const muted = theme === 'dark' ? 'rgba(244,242,233,.58)' : '#84908b';
      const gridColor = theme === 'dark' ? 'rgba(255,255,255,.10)' : '#e9e5dc';
      const axisColor = theme === 'dark' ? 'rgba(255,255,255,.18)' : '#d9d4ca';
      const bandFill = theme === 'dark' ? 'rgba(182,224,205,.10)' : 'rgba(188,216,202,.25)';
      const bandLine = theme === 'dark' ? 'rgba(182,224,205,.22)' : 'rgba(70,128,107,.20)';
      const surface = theme === 'dark' ? '#173f37' : '#fffdfa';
      const highColor = theme === 'dark' ? '#f2a98f' : '#c76548';
      const lowColor = theme === 'dark' ? '#9fc4e1' : '#4e7e9f';
      const padLeft = compact ? 18 : 52;
      const padRight = compact ? 14 : 22;
      const padTop = compact ? 18 : 30;
      const padBottom = compact ? 26 : 34;
      const plotWidth = Math.max(10, width - padLeft - padRight);
      const plotHeight = Math.max(10, height - padTop - padBottom);

      container.innerHTML = '';
      container.classList.toggle('chart-dark', theme === 'dark');
      container.classList.toggle('chart-compact', compact);

      if (!points.length) {
        const empty = document.createElement('div');
        empty.className = 'chart-empty';
        empty.innerHTML = `<span>${escapeHTML(config.emptyText || '还没有足够的数据')}</span>`;
        container.appendChild(empty);
        return;
      }

      let domainMin = Infinity;
      let domainMax = -Infinity;
      points.forEach((point) => {
        const hasRef = config.showReference !== false && Number.isFinite(point.low) && Number.isFinite(point.high);
        domainMin = Math.min(domainMin, point.value, hasRef ? point.low : Infinity);
        domainMax = Math.max(domainMax, point.value, hasRef ? point.high : -Infinity);
      });
      const yScale = buildYScale(domainMin, domainMax, compact ? 3 : 4, domainMin >= 0);
      const yMin = yScale.min;
      const yMax = yScale.max;

      const minDate = fromDateKey(points[0].date).getTime();
      const maxDate = fromDateKey(points[points.length - 1].date).getTime();
      const spanDays = Math.max(1, Math.round((maxDate - minDate) / 86400000));
      const xFor = (p) => {
        if (points.length === 1 || maxDate === minDate) return padLeft + plotWidth / 2;
        const d = fromDateKey(p.date).getTime();
        return padLeft + ((d - minDate) / (maxDate - minDate)) * plotWidth;
      };
      const yFor = (value) => padTop + plotHeight - ((Number(value) - yMin) / (yMax - yMin)) * plotHeight;

      const positions = points.map((p) => ({
        point: p,
        x: xFor(p),
        y: yFor(p.value),
        status: p.status || 'unknown'
      }));

      const svgNS = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(svgNS, 'svg');
      svg.setAttribute('class', 'trend-svg');
      svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
      svg.setAttribute('width', '100%');
      svg.setAttribute('height', String(height));
      svg.setAttribute('preserveAspectRatio', 'none');
      svg.setAttribute('role', 'group');
      svg.setAttribute('tabindex', '0');
      const first = points[0];
      const last = points[points.length - 1];
      const describe = (point) => `${formatDate(point.date, { year: true })} · ${formatEntry(point, config.indicator)} ${indicator.unit || ''}，${tooltipStatusCopy(point)}，参考 ${formatEntryRange(point, config.indicator)}`;
      const summary = `${indicator.name || config.indicator}，共 ${points.length} 次检查。${points.length > 1 ? `首次 ${describe(first)}。` : ''}最近 ${describe(last)}。左右键依次查看${config.onSelect ? '，回车打开详情' : ''}。`;
      svg.setAttribute('aria-label', summary);

      const title = document.createElementNS(svgNS, 'title');
      title.textContent = summary;
      svg.appendChild(title);

      const defs = document.createElementNS(svgNS, 'defs');
      const gradientId = `chartGradient${++chartCounter}`;
      const gradient = document.createElementNS(svgNS, 'linearGradient');
      gradient.setAttribute('id', gradientId);
      gradient.setAttribute('x1', '0'); gradient.setAttribute('y1', '0');
      gradient.setAttribute('x2', '0'); gradient.setAttribute('y2', '1');
      const stop1 = document.createElementNS(svgNS, 'stop');
      stop1.setAttribute('offset', '0%');
      stop1.setAttribute('stop-color', accent);
      stop1.setAttribute('stop-opacity', theme === 'dark' ? '.20' : '.12');
      const stop2 = document.createElementNS(svgNS, 'stop');
      stop2.setAttribute('offset', '100%');
      stop2.setAttribute('stop-color', accent);
      stop2.setAttribute('stop-opacity', '0');
      gradient.appendChild(stop1); gradient.appendChild(stop2);
      defs.appendChild(gradient);
      svg.appendChild(defs);

      // Horizontal grid + y labels.
      if (!compact || config.showYAxis) {
        yScale.ticks.forEach((tick) => {
          const y = yFor(tick);
          if (y < padTop - 1 || y > padTop + plotHeight + 1) return;
          const line = document.createElementNS(svgNS, 'line');
          line.setAttribute('x1', padLeft);
          line.setAttribute('x2', padLeft + plotWidth);
          line.setAttribute('y1', y);
          line.setAttribute('y2', y);
          line.setAttribute('stroke', gridColor);
          line.setAttribute('stroke-width', '1');
          svg.appendChild(line);
          if (!compact) {
            const label = document.createElementNS(svgNS, 'text');
            label.setAttribute('x', padLeft - 12);
            label.setAttribute('y', y + 3.5);
            label.setAttribute('text-anchor', 'end');
            label.setAttribute('class', 'chart-axis-label');
            label.setAttribute('fill', muted);
            label.textContent = formatTick(tick);
            svg.appendChild(label);
          }
        });
      }

      // Adjacent visits with the same reference share a band. Split at the
      // midpoint so a new laboratory never recolors older observations.
      if (config.showReference !== false) {
        const bands = [];
        positions.forEach(({ point, x }, i) => {
          const prev = bands[bands.length - 1];
          if (prev && sameReference(prev.point, point, config.indicator)) return;
          const left = i ? (positions[i - 1].x + x) / 2 : padLeft;
          if (prev) prev.right = left;
          bands.push({ point, left, right: padLeft + plotWidth });
        });
        bands.forEach(({ point, left, right }) => {
          const top = yFor(point.high);
          const bottom = yFor(point.low);
          if (!(bottom > top && right > left)) return;
          const band = document.createElementNS(svgNS, 'rect');
          band.setAttribute('class', 'chart-reference');
          band.setAttribute('x', left);
          band.setAttribute('y', top);
          band.setAttribute('width', right - left);
          band.setAttribute('height', bottom - top);
          band.setAttribute('fill', bandFill);
          svg.appendChild(band);
          (point.upperOnly ? [top] : [top, bottom]).forEach((y) => {
            const line = document.createElementNS(svgNS, 'line');
            line.setAttribute('x1', left);
            line.setAttribute('x2', right);
            line.setAttribute('y1', y);
            line.setAttribute('y2', y);
            line.setAttribute('stroke', bandLine);
            line.setAttribute('stroke-dasharray', '3 5');
            svg.appendChild(line);
          });
        });
      }

      // X axis baseline.
      if (!compact || config.showXAxis) {
        const axis = document.createElementNS(svgNS, 'line');
        axis.setAttribute('x1', padLeft);
        axis.setAttribute('x2', padLeft + plotWidth);
        axis.setAttribute('y1', padTop + plotHeight);
        axis.setAttribute('y2', padTop + plotHeight);
        axis.setAttribute('stroke', axisColor);
        axis.setAttribute('stroke-width', '1');
        svg.appendChild(axis);
      }

      // Use pixel spacing rather than equally spaced indexes for clustered dates.
      if (config.showXAxis !== false) {
        const limit = compact ? 3 : 6;
        const gap = Math.max(spanDays > 300 ? 78 : 56, plotWidth / (limit - 1));
        const labels = [positions[0]];
        const tail = positions[positions.length - 1];
        positions.slice(1, -1).forEach((pos) => {
          if (pos.x - labels[labels.length - 1].x >= gap && tail.x - pos.x >= gap) labels.push(pos);
        });
        if (tail.x - labels[0].x >= 48) labels.push(tail);
        labels.forEach((pos, i) => {
          const node = document.createElementNS(svgNS, 'text');
          const anchor = labels.length === 1 ? 'middle' : !i ? 'start' : i === labels.length - 1 ? 'end' : 'middle';
          node.setAttribute('x', pos.x);
          node.setAttribute('y', height - 10);
          node.setAttribute('text-anchor', anchor);
          node.setAttribute('fill', muted);
          node.setAttribute('class', 'chart-axis-label');
          node.textContent = xLabel(pos.point.date, spanDays);
          svg.appendChild(node);
        });
      }

      // Area + line.
      const segments = [];
      positions.forEach((pos, i) => {
        if (pos.point.op) return;
        if (!i || compareEntries(pos.point, positions[i - 1].point, config.indicator) === null) segments.push([]);
        segments[segments.length - 1].push(pos);
      });
      const paths = segments.filter((segment) => segment.length > 1).map((segment) => ({
        d: segment.map((pos, i) => `${i ? 'L' : 'M'}${pos.x.toFixed(2)},${pos.y.toFixed(2)}`).join(' '),
        left: segment[0].x,
        right: segment[segment.length - 1].x
      }));
      const lineD = paths.map(({ d }) => d).join(' ');
      if (lineD) {
        const baseY = padTop + plotHeight;
        const areaD = paths.map(({ d, left, right }) => `${d} L${right},${baseY} L${left},${baseY} Z`).join(' ');
        const area = document.createElementNS(svgNS, 'path');
        area.setAttribute('d', areaD);
        area.setAttribute('fill', `url(#${gradientId})`);
        area.setAttribute('class', 'chart-area');
        svg.appendChild(area);
      }

      if (lineD) {
        const path = document.createElementNS(svgNS, 'path');
        path.setAttribute('d', lineD);
        path.setAttribute('fill', 'none');
        path.setAttribute('stroke', accent);
        path.setAttribute('stroke-width', compact ? '2.2' : '2.4');
        path.setAttribute('stroke-linecap', 'round');
        path.setAttribute('stroke-linejoin', 'round');
        path.setAttribute('class', 'chart-line');
        svg.appendChild(path);
        if (config.animate !== false && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
          requestAnimationFrame(() => {
            try {
              const length = path.getTotalLength();
              if (!length || !path.animate) return;
              path.style.strokeDasharray = String(length);
              path.style.strokeDashoffset = String(length);
              path.animate(
                [{ strokeDashoffset: length }, { strokeDashoffset: 0 }],
                { duration: 900, easing: 'cubic-bezier(.22,.75,.25,1)', fill: 'forwards' }
              );
            } catch (error) { /* Drawing still works without the animation. */ }
          });
        }
      }

      // Points.
      const pointColor = (status) => status === 'high' ? highColor : status === 'low' ? lowColor : status === 'in-range' ? accent : muted;
      positions.forEach((pos, index) => {
        const statusColor = pointColor(pos.status);
        const isLast = index === positions.length - 1;
        if (isLast) {
          const ring = document.createElementNS(svgNS, 'circle');
          ring.setAttribute('cx', pos.x);
          ring.setAttribute('cy', pos.y);
          ring.setAttribute('r', compact ? '7' : '8');
          ring.setAttribute('fill', statusColor);
          ring.setAttribute('opacity', theme === 'dark' ? '.22' : '.14');
          ring.setAttribute('class', 'chart-point-ring');
          svg.appendChild(ring);
        }
        const dot = document.createElementNS(svgNS, pos.point.op ? 'path' : 'circle');
        if (pos.point.op) {
          const sign = pos.point.op === '<' ? 1 : -1;
          const radius = compact ? 4 : 5;
          dot.setAttribute('d', `M${pos.x - radius},${pos.y - sign * 3} h${2 * radius} l-${radius},${sign * (radius + 3)} Z`);
          dot.setAttribute('stroke-linejoin', 'round');
        } else {
          dot.setAttribute('cx', pos.x);
          dot.setAttribute('cy', pos.y);
          dot.setAttribute('r', isLast ? (compact ? '4.2' : '4.8') : (compact ? '3' : '3.6'));
        }
        dot.setAttribute('fill', surface);
        dot.setAttribute('stroke', statusColor);
        dot.setAttribute('stroke-width', isLast ? '2.6' : '2');
        dot.setAttribute('class', 'chart-point');
        dot.setAttribute('data-index', String(index));
        const dotTitle = document.createElementNS(svgNS, 'title');
        dotTitle.textContent = describe(pos.point);
        dot.appendChild(dotTitle);
        svg.appendChild(dot);
      });

      // Hover guide.
      const guide = document.createElementNS(svgNS, 'line');
      guide.setAttribute('x1', 0); guide.setAttribute('x2', 0);
      guide.setAttribute('y1', padTop); guide.setAttribute('y2', padTop + plotHeight);
      guide.setAttribute('stroke', theme === 'dark' ? 'rgba(255,255,255,.28)' : 'rgba(36,75,65,.20)');
      guide.setAttribute('stroke-dasharray', '3 4');
      guide.setAttribute('visibility', 'hidden');
      svg.appendChild(guide);

      const hoverDot = document.createElementNS(svgNS, 'circle');
      hoverDot.setAttribute('r', '5.5');
      hoverDot.setAttribute('fill', surface);
      hoverDot.setAttribute('stroke', accent);
      hoverDot.setAttribute('stroke-width', '2.4');
      hoverDot.setAttribute('visibility', 'hidden');
      svg.appendChild(hoverDot);

      container.appendChild(svg);

      const tooltip = document.createElement('div');
      tooltip.className = 'chart-tooltip';
      tooltip.setAttribute('role', 'status');
      tooltip.hidden = true;
      container.appendChild(tooltip);

      function positionTooltip(pos, point) {
        const tipWidth = 184;
        const px = pos.x;
        const py = pos.y;
        const left = Math.min(Math.max(px, tipWidth / 2 + 4), width - tipWidth / 2 - 4);
        const useBelow = py < 105;
        tooltip.style.left = `${left}px`;
        tooltip.style.top = `${useBelow ? py + 18 : py - 14}px`;
        tooltip.classList.toggle('tooltip-below', useBelow);
        const statusText = tooltipStatusCopy(point);
        const statusClass = statusTone(point.status);
        tooltip.innerHTML = `
          <span class="tip-date">${formatDate(point.date, { year: true })} · ${weekdayCN(point.date)}</span>
          <span class="tip-value">${escapeHTML(formatEntry(point, config.indicator))} <em>${escapeHTML(indicator.unit || '')}</em></span>
          <span class="tip-meta"><span class="tip-status ${statusClass}">${statusText}</span><span>参考 ${escapeHTML(formatEntryRange(point, config.indicator))}</span></span>
        `;
        tooltip.hidden = false;
      }

      function setActive(index) {
        if (!positions[index]) return;
        activeIndex = index;
        const pos = positions[index];
        guide.setAttribute('x1', pos.x);
        guide.setAttribute('x2', pos.x);
        guide.setAttribute('visibility', 'visible');
        hoverDot.setAttribute('cx', pos.x);
        hoverDot.setAttribute('cy', pos.y);
        hoverDot.setAttribute('stroke', pointColor(pos.status));
        hoverDot.setAttribute('visibility', pos.point.op ? 'hidden' : 'visible');
        positionTooltip(pos, pos.point);
        Array.from(svg.querySelectorAll('.chart-point')).forEach((dot) => {
          dot.classList.toggle('is-active', Number(dot.getAttribute('data-index')) === index);
        });
      }

      function hideActive() {
        activeIndex = -1;
        guide.setAttribute('visibility', 'hidden');
        hoverDot.setAttribute('visibility', 'hidden');
        tooltip.hidden = true;
        Array.from(svg.querySelectorAll('.chart-point.is-active')).forEach((dot) => dot.classList.remove('is-active'));
      }

      function nearestPoint(event) {
        const rect = svg.getBoundingClientRect();
        if (!rect.width || !rect.height) return -1;
        const x = ((event.clientX - rect.left) / rect.width) * width;
        const y = ((event.clientY - rect.top) / rect.height) * height;
        let nearest = -1;
        let distance = Infinity;
        positions.forEach((pos, index) => {
          const dx = Math.abs(pos.x - x);
          const dy = Math.abs(pos.y - y);
          if (dx > 30) return;
          const d = Math.hypot(dx, dy * (dx <= 12 && dy <= 12 ? 0.15 : 0.08));
          if (d < distance) { distance = d; nearest = index; }
        });
        return nearest;
      }

      svg.addEventListener('pointermove', (event) => {
        if (event.pointerType === 'touch') return;
        const index = nearestPoint(event);
        if (index === activeIndex) return;
        if (index < 0) hideActive();
        else setActive(index);
      });
      svg.addEventListener('pointerleave', (event) => {
        if (event.pointerType !== 'touch') hideActive();
      });
      svg.addEventListener('click', (event) => {
        const index = nearestPoint(event);
        if (index < 0) return hideActive();
        setActive(index);
        config.onSelect?.(positions[index].point);
      });
      svg.addEventListener('focus', () => {
        if (activeIndex < 0 && svg.matches(':focus-visible')) setActive(positions.length - 1);
      });
      svg.addEventListener('blur', hideActive);
      svg.addEventListener('keydown', (event) => {
        if (event.ctrlKey || event.altKey || event.metaKey) return;
        const index = activeIndex < 0 ? positions.length - 1 : activeIndex;
        switch (event.key) {
          case 'ArrowLeft': setActive(Math.max(index - 1, 0)); break;
          case 'ArrowRight': setActive(Math.min(index + 1, positions.length - 1)); break;
          case 'Home': setActive(0); break;
          case 'End': setActive(positions.length - 1); break;
          case 'Escape': hideActive(); break;
          case ' ':
          case 'Enter': config.onSelect?.(positions[index].point); break;
          default: return;
        }
        event.preventDefault();
      });

      // Keep the latest point visible if a tooltip is open while resizing.
      if (activeIndex >= 0) setActive(Math.min(activeIndex, positions.length - 1));
    }

    observer = new ResizeObserver((entries) => {
      const width = Math.floor(entries[0].contentRect.width);
      if (Math.abs(width - currentWidth) > 2) {
        currentWidth = width;
        if (frame) cancelAnimationFrame(frame);
        frame = requestAnimationFrame(draw);
      }
    });
    observer.observe(container);
    // Draw synchronously after layout has settled.
    currentWidth = Math.floor(container.clientWidth);
    draw();
    return { destroy: destroy };
  }

  JK.charts = { mountLineChart };
})();
