(function () {
    'use strict';

    const southBay = { lat: 33.8492, lon: -118.3884 };
    const usgsFeed = 'https://earthquake.usgs.gov/fdsnws/event/1/query';
    const themeKey = 'mw-eqlive-theme';
    const refreshButtons = new Map();
    const cameras = [
        {
            name: 'Redondo Beach Topaz Jetty',
            url: 'https://www.luvinlife.me/Beach_Cam_files/widget1_markup.html',
            title: 'Redondo Beach Topaz Jetty live camera',
            referrerPolicy: 'strict-origin-when-cross-origin'
        },
        {
            name: 'Redondo Beach Harbor (South)',
            url: 'https://www.youtube-nocookie.com/embed/Ni7v-aIa3bw?autoplay=1&mute=1&playsinline=1&rel=0',
            title: 'Redondo Beach Harbor south live camera',
            referrerPolicy: 'origin'
        }
    ];
    let quakeMap = null;
    let quakeLayer = null;
    let radiusLayer = null;
    let hasQuakeData = false;
    let seismicRequestId = 0;
    let cameraIndex = 0;

    function byId(id) {
        return document.getElementById(id);
    }

    function setText(id, value) {
        const element = byId(id);
        if (element) element.textContent = value;
    }

    function setStatus(id, value, state) {
        const element = byId(id);
        if (!element) return;
        element.textContent = value;
        if (state) element.dataset.state = state;
        else delete element.dataset.state;
    }

    function formatClock(date, timeZone) {
        const options = { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false };
        if (timeZone) options.timeZone = timeZone;
        return new Intl.DateTimeFormat('en-US', options).format(date);
    }

    function formatLocalTime(value) {
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return { local: '--', utc: '--' };
        let local;
        try {
            local = new Intl.DateTimeFormat('en-US', {
                timeZone: 'America/Los_Angeles',
                month: '2-digit',
                day: '2-digit',
                hour: '2-digit',
                minute: '2-digit',
                hour12: false
            }).format(date);
        } catch (error) {
            console.warn('Pacific event time is unavailable; using browser local time.', error);
            local = date.toLocaleString();
        }
        return { local: local, utc: `${formatClock(date, 'UTC')}Z` };
    }

    function updateClock() {
        const now = new Date();
        let localTime;
        try {
            localTime = formatClock(now, 'America/Los_Angeles');
        } catch (error) {
            console.warn('Pacific time is unavailable; using browser local time.', error);
            localTime = formatClock(now);
        }
        setText('wall-clock-local', `${localTime} PT`);
        setText('wall-clock-utc', `${formatClock(now, 'UTC')} UTC`);
    }

    function applyTheme(theme, save) {
        const mode = theme === 'light' ? 'light' : 'dark';
        document.documentElement.dataset.theme = mode;
        const meta = document.querySelector('meta[name="theme-color"]');
        if (meta) meta.content = mode === 'dark' ? '#07111b' : '#e8edf1';
        const button = byId('theme-toggle');
        button.textContent = mode === 'dark' ? 'LIGHT' : 'DARK';
        button.setAttribute('aria-label', `Switch to ${mode === 'dark' ? 'light' : 'dark'} mode`);
        button.setAttribute('aria-pressed', String(mode === 'light'));
        if (quakeMap) window.setTimeout(() => quakeMap.invalidateSize(), 0);
        if (save) {
            try {
                localStorage.setItem(themeKey, mode);
            } catch (error) {
                console.warn('Unable to save the earthquake livestream theme:', error);
            }
        }
    }

    async function fetchWithTimeout(url, options) {
        if (typeof AbortController === 'undefined') return fetch(url, options || {});
        const controller = new AbortController();
        const timer = window.setTimeout(() => controller.abort(), 15000);
        try {
            return await fetch(url, Object.assign({}, options || {}, { signal: controller.signal }));
        } finally {
            window.clearTimeout(timer);
        }
    }

    async function jsonResponse(response) {
        if (!response.ok) throw new Error(`USGS catalog returned HTTP ${response.status}.`);
        return response.json();
    }

    function withButton(buttonId, task) {
        const button = byId(buttonId);
        if (refreshButtons.get(button)) return Promise.resolve();
        refreshButtons.set(button, true);
        const label = button.textContent;
        button.disabled = true;
        button.textContent = 'WAIT';
        return Promise.resolve().then(task).finally(() => {
            refreshButtons.delete(button);
            button.disabled = false;
            button.textContent = label;
        });
    }

    function distanceMiles(lat1, lon1, lat2, lon2) {
        const radians = value => value * Math.PI / 180;
        const dLat = radians(lat2 - lat1);
        const dLon = radians(lon2 - lon1);
        const rawA = Math.sin(dLat / 2) ** 2 +
            Math.cos(radians(lat1)) * Math.cos(radians(lat2)) * Math.sin(dLon / 2) ** 2;
        const a = Math.min(1, Math.max(0, rawA));
        return 3958.7613 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    }

    function magnitudeColor(magnitude) {
        if (magnitude >= 5) return '#b42318';
        if (magnitude >= 4) return '#d97706';
        if (magnitude >= 3) return '#a16207';
        return '#167b67';
    }

    function initializeQuakeMap() {
        const mapNode = byId('quake-map');
        if (!window.L) {
            mapNode.textContent = 'Interactive map unavailable. The earthquake catalog remains available below.';
            return;
        }

        const leaflet = window.L;
        quakeMap = leaflet.map(mapNode, { zoomControl: false }).setView([34.8, -116.2], 5);
        leaflet.control.zoom({ position: 'topright' }).addTo(quakeMap);
        leaflet.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            maxZoom: 12,
            attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
        }).addTo(quakeMap);
        radiusLayer = leaflet.layerGroup().addTo(quakeMap);
        quakeLayer = leaflet.featureGroup().addTo(quakeMap);
        leaflet.circleMarker([southBay.lat, southBay.lon], {
            radius: 6,
            color: '#ffffff',
            weight: 2,
            fillColor: '#ff8a24',
            fillOpacity: 1
        }).bindTooltip('South Bay reference').addTo(quakeMap);
        window.setTimeout(() => quakeMap.invalidateSize(), 150);
        window.addEventListener('resize', () => quakeMap.invalidateSize());
    }

    function renderQuakeMap(events, radiusMiles) {
        if (!quakeMap || !quakeLayer || !radiusLayer) return;
        const leaflet = window.L;
        quakeLayer.clearLayers();
        radiusLayer.clearLayers();
        leaflet.circle([southBay.lat, southBay.lon], {
            radius: radiusMiles * 1609.344,
            color: '#ff8a24',
            weight: 1,
            opacity: 0.75,
            dashArray: '5 5',
            fillColor: '#ff8a24',
            fillOpacity: 0.035
        }).addTo(radiusLayer);

        events.forEach(event => {
            const color = magnitudeColor(event.magnitude);
            const marker = leaflet.circleMarker([event.lat, event.lon], {
                radius: Math.max(5, Math.min(14, 4 + event.magnitude * 1.5)),
                color: color,
                fillColor: color,
                fillOpacity: 0.78,
                weight: 1.5
            });
            const popup = document.createElement('div');
            const place = document.createElement('strong');
            place.textContent = event.place || 'Earthquake location not reported';
            const details = document.createElement('div');
            const time = formatLocalTime(event.time);
            details.textContent = `M ${event.magnitude.toFixed(1)} · ${event.depth.toFixed(1)} km deep · ${time.local} PT / ${time.utc} UTC`;
            popup.append(place, details);
            marker.bindPopup(popup);
            quakeLayer.addLayer(marker);
        });
    }

    function addCell(row, text, className) {
        const cell = document.createElement('td');
        if (className) cell.className = className;
        cell.textContent = text;
        row.appendChild(cell);
        return cell;
    }

    function renderEvents(events, emptyMessage) {
        const tbody = byId('quake-list');
        tbody.replaceChildren();
        setText('quake-count', `${events.length} EVENTS`);
        if (!events.length) {
            const row = document.createElement('tr');
            const cell = addCell(row, emptyMessage || 'No earthquakes match the selected filters.', 'event-empty');
            cell.colSpan = 5;
            tbody.appendChild(row);
            return;
        }

        const mobile = window.matchMedia('(max-width: 700px)').matches;
        events.slice(0, mobile ? 3 : 7).forEach(event => {
            const row = document.createElement('tr');
            const magnitudeCell = document.createElement('td');
            const badge = document.createElement('span');
            badge.className = 'event-magnitude';
            badge.dataset.level = event.magnitude >= 5 ? 'strong' : event.magnitude >= 4 ? 'moderate' : event.magnitude >= 3 ? 'light' : 'minor';
            badge.textContent = event.magnitude.toFixed(1);
            magnitudeCell.appendChild(badge);
            row.appendChild(magnitudeCell);

            const timeCell = document.createElement('td');
            const time = formatLocalTime(event.time);
            const local = document.createElement('span');
            local.className = 'event-time-local';
            local.textContent = time.local;
            const utc = document.createElement('span');
            utc.className = 'event-time-utc';
            utc.textContent = time.utc;
            timeCell.append(local, utc);
            row.appendChild(timeCell);

            addCell(row, `${event.lat.toFixed(3)} / ${event.lon.toFixed(3)}`);
            addCell(row, `${event.depth.toFixed(1)} km`);
            const locationCell = document.createElement('td');
            const link = document.createElement('a');
            link.className = 'event-location';
            link.href = event.url;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.textContent = event.place || 'USGS event';
            locationCell.appendChild(link);
            row.appendChild(locationCell);
            tbody.appendChild(row);
        });
    }

    async function loadSeismic() {
        const requestId = ++seismicRequestId;
        setStatus('quake-status', 'QUERYING USGS CATALOG…', 'loading');
        const radiusMiles = Number(byId('quake-radius').value);
        const minMagnitude = Number(byId('quake-min-magnitude').value);
        const params = new URLSearchParams({
            format: 'geojson',
            starttime: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString(),
            minmagnitude: String(minMagnitude),
            latitude: String(southBay.lat),
            longitude: String(southBay.lon),
            maxradiuskm: String(Math.round(radiusMiles * 1.609344)),
            orderby: 'time'
        });

        try {
            const response = await fetchWithTimeout(`${usgsFeed}?${params}`, { cache: 'default' });
            const payload = await jsonResponse(response);
            if (requestId !== seismicRequestId) return;
            const features = Array.isArray(payload.features) ? payload.features : [];
            const events = features.map(feature => {
                const coordinates = feature.geometry && feature.geometry.coordinates;
                const properties = feature.properties || {};
                if (!Array.isArray(coordinates) || coordinates.length < 3 || properties.mag === null || properties.mag === undefined) return null;
                const event = {
                    magnitude: Number(properties.mag),
                    time: Number(properties.time),
                    depth: Number(coordinates[2]),
                    lon: Number(coordinates[0]),
                    lat: Number(coordinates[1]),
                    place: properties.place,
                    url: properties.url
                };
                if (![event.magnitude, event.time, event.depth, event.lon, event.lat].every(Number.isFinite)) return null;
                return event;
            }).filter(Boolean).filter(event => distanceMiles(southBay.lat, southBay.lon, event.lat, event.lon) <= radiusMiles)
                .sort((a, b) => b.time - a.time);

            renderEvents(events);
            renderQuakeMap(events, radiusMiles);
            hasQuakeData = true;
            setStatus('quake-status', `CATALOG UPDATED ${formatClock(new Date(), 'America/Los_Angeles')} PT · AUTO-REFRESH 60 SEC`, 'success');
        } catch (error) {
            if (requestId !== seismicRequestId) return;
            console.error('Unable to refresh the USGS seismic catalog:', error);
            setStatus('quake-status', `${error.message} · Previous event rows retained when available.`, 'error');
            if (!hasQuakeData) renderEvents([], 'USGS catalog data unavailable.');
        }
    }

    function showCamera(index) {
        cameraIndex = (index + cameras.length) % cameras.length;
        const camera = cameras[cameraIndex];
        const iframe = byId('rotating-camera');
        iframe.src = camera.url;
        iframe.title = camera.title;
        iframe.referrerPolicy = camera.referrerPolicy;
        setText('camera-source-name', camera.name);
        const link = byId('camera-source-link');
        link.href = camera.url;
        link.textContent = camera.url.indexOf('youtube') !== -1 ? 'OPEN FEED ↗' : 'OPEN SOURCE ↗';
        setStatus('camera-status', `CAMERA ${cameraIndex + 1}/${cameras.length} · AUTO-SWAP EVERY 45 SEC`, 'success');
    }

    function configureSeismicVideo() {
        const params = new URLSearchParams({
            autoplay: '1',
            mute: '1',
            playsinline: '1',
            controls: '1',
            rel: '0',
            enablejsapi: '1',
            origin: window.location.origin,
            widget_referrer: window.location.href
        });
        byId('seismic-video').src = `https://www.youtube-nocookie.com/embed/Fsa-swMaGhQ?${params.toString()}`;
    }

    function initialize() {
        let theme = 'dark';
        try {
            const saved = localStorage.getItem(themeKey);
            if (saved === 'dark' || saved === 'light') theme = saved;
        } catch (error) {
            console.warn('Unable to read the earthquake livestream theme:', error);
        }
        applyTheme(theme, false);
        byId('theme-toggle').addEventListener('click', () => {
            applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark', true);
        });
        byId('refresh-all').addEventListener('click', () => withButton('refresh-all', loadSeismic));
        byId('quake-radius').addEventListener('change', loadSeismic);
        byId('quake-min-magnitude').addEventListener('change', loadSeismic);
        byId('camera-next').addEventListener('click', () => showCamera(cameraIndex + 1));
        initializeQuakeMap();
        showCamera(0);
        configureSeismicVideo();
        updateClock();
        window.setInterval(updateClock, 1000);
        window.setInterval(() => showCamera(cameraIndex + 1), 45000);
        loadSeismic();
        window.setInterval(loadSeismic, 60000);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initialize, { once: true });
    } else {
        initialize();
    }
})();
