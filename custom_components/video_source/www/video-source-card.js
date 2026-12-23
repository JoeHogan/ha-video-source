import {
    LitElement,
    html,
    css
} from "./lit-element.bundle.js";

const SUPPORTED_ASPECT_RATIOS = {
    '4:3': '4 / 3',
    '4/3': '4 / 3',
    '16:9': '16 / 9',
    '16/9': '16 / 9',
};

const activeFullscreenCards = new Set();

class VideoSourceCard extends LitElement {

    constructor() {
        super();
        this._forceUpdate = false;
        this.fullscreen = false;
        this.mute = true;
        this.talking = false;
        this.twoWayAudioSupported = false;
        this.iframe = null;
        this.previewImage = document.createElement('img');
        this.previewImage.className = 'preview-image';
        this.previewTimer = null;
        this.previewGeneration = 0;
        this.playingImagePreview = false;
        this.ongoingEvents = [];
        this.dismissedEvents = new Set();
        this.offDebounceTimers = new Map();
    }

    static get properties() {
        return {
            hass: {},
            config: {},
        };
    }

    requestUpdate(name, oldValue, options) {
        if (name === undefined) {
            this._forceUpdate = true;
        }
        return super.requestUpdate(name, oldValue, options);
    }

    shouldUpdate(changedProps) {
        if (this._forceUpdate) {
            this._forceUpdate = false;
            return true;
        }
        if (changedProps.size !== 1 || !changedProps.has('hass')) {
            return true;
        }
        const oldHass = changedProps.get('hass');
        if (!oldHass || !this.hass) {
            return true;
        }
        for (const entityId of this.getWatchedEntities()) {
            if (oldHass.states?.[entityId]?.state !== this.hass.states?.[entityId]?.state) {
                return true;
            }
        }
        return false;
    }

    getWatchedEntities() {
        const entities = [];
        if (this.config?.activity) {
            const list = Array.isArray(this.config.activity) ? this.config.activity : [this.config.activity];
            for (const item of list) {
                if (item?.entity) entities.push(item.entity);
            }
        }
        if (this.config?.event) {
            const list = Array.isArray(this.config.event) ? this.config.event : [this.config.event];
            for (const item of list) {
                if (item?.entity) entities.push(item.entity);
            }
        }
        return entities;
    }

    render() {
        return html`
            <ha-card>
                <div class="webrtc-video ${this.fullscreen ? 'fullscreen' : ''} ${this.getActivity().length ? 'activity' : ''} ${this.getOpenOnEvent() ? 'ongoing-event' : ''}">

                    <div class="webrtc-video-container" style="${this.getAspectRatioStyle()}">

                        <div class="webrtc-video-overlay" @click="${this.toggleFullscreen}">

                            ${this.getActivityBadges()}

                            ${this.fullscreen ?
                html`
                                    <div class="webrtc-video-controls" @click="${this.controlsClicked}">
                                        <button type="button" @click="${this.toggleMute}">${this.mute ? html`<ha-icon icon="mdi:volume-off"></ha-icon>` : html`<ha-icon icon="mdi:volume-high"></ha-icon>`}</button>
                                        ${this.intercomConfig && 1 === 2 ?
                        html`
                                                <ha-intercom-card .hass=${this.hass} .config=${this.intercomConfig}></ha-intercom-card>
                                            ` :
                        html``
                    }
                                        <button type="button" @click="${this.restartVideo}"><ha-icon icon="mdi:restart"></ha-icon></button>
                                        ${this.isTwoWayAudioEnabled() ?
                        html`
                                                <button
                                                    type="button"
                                                    class="two-way-audio ${this.talking ? 'talking' : ''}"
                                                    @pointerdown="${this.startTwoWayAudio}"
                                                    @pointerup="${this.stopTwoWayAudio}"
                                                    @pointercancel="${this.stopTwoWayAudio}"
                                                    @lostpointercapture="${this.stopTwoWayAudio}"
                                                    @contextmenu="${this.preventContextMenu}"
                                                >${this.talking ? html`<ha-icon icon="mdi:microphone"></ha-icon>` : html`<ha-icon icon="mdi:microphone-off"></ha-icon>`}</button>
                                            ` :
                        html``
                    }
                                    </div>
                                `
                :
                html``
            }

                            ${this.getName()}

                        </div>

                        ${this.shouldUseIframe() ? this.ensureIframe() : this.previewImage}

                    </div>

                </div>
            </ha-card>
        `;
    }

    getActivity() {
        if (this.config?.activity && this.hass?.states) {
            let activities = Array.isArray(this.config.activity) ? this.config.activity : [this.config.activity];
            return activities.filter((activity) => {
                let entity = this.hass.states[activity?.entity] || {};
                let state = entity.state || 'Unknown';
                let matchState = activity.state || true; // default matching state
                return state === matchState ? true : false;
            });
        }
        return [];
    }

    getOpenOnEvent() {
        if (this.config?.event && this.hass?.states) {
            let events = Array.isArray(this.config.event) ? this.config.event : [this.config.event];
            let ongoingEvents = events.filter((event) => {
                let entity = this.hass.states[event?.entity] || {};
                let state = entity.state || 'Unknown';
                let matchState = event.state || true; // default matching state
                let show = state === matchState ? true : false;

                let existing = this.ongoingEvents.find(oe => oe.entity === event.entity);
                if (existing) {
                    if (!show) {
                        // Sensor went off — debounce before removing so brief
                        // flickers don't reset dismissal state
                        if (!this.offDebounceTimers.has(event.entity)) {
                            let debounceMs = (event.debounceSeconds || 30) * 1000;
                            let timer = setTimeout(() => {
                                // Debounce expired — sensor genuinely off, full reset
                                this.ongoingEvents = this.ongoingEvents.filter(oe => oe.entity !== event.entity);
                                this.dismissedEvents.delete(event.entity);
                                this.offDebounceTimers.delete(event.entity);
                                this.requestUpdate();
                            }, debounceMs);
                            this.offDebounceTimers.set(event.entity, timer);
                        }
                        // During debounce, preserve current show state so
                        // fullscreen stays open if user hasn't dismissed
                        return existing.show;
                    }
                    // Sensor is on — cancel any pending off-debounce
                    if (this.offDebounceTimers.has(event.entity)) {
                        clearTimeout(this.offDebounceTimers.get(event.entity));
                        this.offDebounceTimers.delete(event.entity);
                    }
                    // If user already dismissed this event, don't re-open
                    if (this.dismissedEvents.has(event.entity)) {
                        return false;
                    }
                    if (existing.show) {
                        return true;
                    }
                    return false;
                }
                if (!show) {
                    return false; // not existing but not a matching event
                }
                // New event — if user previously dismissed during this
                // detection cycle (shouldn't normally happen with debounce
                // but acts as a safety net), respect the dismissal
                if (this.dismissedEvents.has(event.entity)) {
                    let oe = { ...event, ...{ show: false } };
                    this.ongoingEvents.push(oe);
                    return false;
                }
                let oe = { ...event, ...{ show: true } };
                this.ongoingEvents.push(oe); // new event. show by default
                if (event.timeoutSeconds) {
                    setTimeout(() => {
                        oe.show = false; // if event has a timeout configured, trigger visibility change
                        this.requestUpdate();
                    }, event.timeoutSeconds * 1000);
                }
                return true;

            })
            let hasOngoingEvents = ongoingEvents?.length || false;

            if (hasOngoingEvents) {
                if (!this.hasOngoingEvents) {
                    this.hasOngoingEvents = true;
                    if (!this.fullscreen) {
                        this.fullScreenAutoToggled = true;
                        queueMicrotask(() => {
                            if (!this.fullscreen && this.hasOngoingEvents) {
                                this.toggleFullscreen();
                            }
                        });
                    }
                }
            } else if (this.hasOngoingEvents) {
                this.hasOngoingEvents = false;
                if (this.fullscreen && this.fullScreenAutoToggled) {
                    this.fullScreenAutoToggled = false;
                    queueMicrotask(() => {
                        if (this.fullscreen && !this.hasOngoingEvents) {
                            this.toggleFullscreen();
                        }
                    });
                }
            }

            return hasOngoingEvents;
        }
        return false;
    }

    hasImagePreview() {
        return typeof this.config?.image_path === 'string' && this.config.image_path.trim().length > 0;
    }

    shouldUseIframe() {
        return !this.hasImagePreview() || this.fullscreen;
    }

    ensureIframe() {
        if (!this.iframe) {
            const iframe = document.createElement('iframe');
            iframe.allow = 'microphone; autoplay';
            iframe.onload = () => {
                if (this.iframe !== iframe) return;
                const key = this.fullScreenAutoToggled ? 'autofullscreen' : 'fullscreen';
                this.postMessage(key, this.fullscreen);
                this.postMessage('mute', this.mute);
            };
            iframe.src = `/video_source/video.html${this.configToQs({
                initialFullscreen: this.fullscreen,
                initialMuted: this.mute,
            })}`;
            this.iframe = iframe;
        }
        return this.iframe;
    }

    destroyIframe() {
        if (!this.iframe) return;
        const iframe = this.iframe;
        this.iframe = null;
        try {
            iframe.contentWindow?.postMessage({ key: 'stop', value: true }, window.location.origin);
        } catch (_) { /* ignore */ }
        iframe.onload = null;
        try {
            iframe.src = 'about:blank';
            iframe.remove();
        } catch (_) { /* ignore */ }
    }

    async getAccessToken() {
        const auth = this.hass?.auth;
        if (auth) {
            try {
                if (auth.expired) {
                    if (!auth._refreshPromise) {
                        auth._refreshPromise = Promise.resolve(auth.refreshAccessToken()).finally(() => {
                            auth._refreshPromise = null;
                        });
                    }
                    await auth._refreshPromise;
                }
                const token = auth.accessToken || auth.data?.access_token;
                if (token) return token;
            } catch (err) {
                console.warn(`video-source-card: unable to refresh token: ${err}`);
            }
        }
        const hc = window.hassConnection;
        if (hc) {
            try {
                const conn = await hc;
                return conn?.auth?.accessToken || conn?.auth?.data?.access_token || '';
            } catch (_) { /* ignore */ }
        }
        return '';
    }

    stopPreviewLoop() {
        this.playingImagePreview = false;
        this.previewGeneration++;
        if (this.previewTimer) {
            clearTimeout(this.previewTimer);
            this.previewTimer = null;
        }
        if (this.previewImage) {
            this.previewImage.onload = null;
            this.previewImage.onerror = null;
            this.previewImage.removeAttribute('src');
        }
    }

    startPreviewLoop() {
        if (!this.hasImagePreview() || this.fullscreen || this.playingImagePreview || !this.isConnected) {
            return;
        }
        this.playingImagePreview = true;
        const gen = ++this.previewGeneration;
        const interval = this.config.previewInterval || 3000;

        const scheduleNext = (delay) => {
            if (!this.playingImagePreview || this.fullscreen || gen !== this.previewGeneration || !this.isConnected) {
                return;
            }
            if (this.previewTimer) {
                clearTimeout(this.previewTimer);
            }
            this.previewTimer = setTimeout(loadFrame, delay);
        };

        const loadFrame = async () => {
            this.previewTimer = null;
            if (!this.playingImagePreview || this.fullscreen || gen !== this.previewGeneration || !this.isConnected) {
                return;
            }
            const otherFullscreen = activeFullscreenCards.size > 0 && !activeFullscreenCards.has(this);
            if (otherFullscreen || document.hidden) {
                scheduleNext(interval);
                return;
            }
            const token = await this.getAccessToken();
            if (!this.playingImagePreview || this.fullscreen || gen !== this.previewGeneration || !this.isConnected) {
                return;
            }
            if (!token) {
                scheduleNext(500);
                return;
            }
            const entryId = encodeURIComponent(this.config.entry_id || 'default');
            const cleanImagePath = this.config.image_path.trim().replace(/^\/+/, '');
            const sep = cleanImagePath.includes('?') ? '&' : '?';
            let settled = false;
            let safetyTimer = null;
            const done = () => {
                if (settled) return;
                settled = true;
                clearTimeout(safetyTimer);
                if (this.previewImage) {
                    this.previewImage.onload = null;
                    this.previewImage.onerror = null;
                }
                scheduleNext(interval);
            };
            safetyTimer = setTimeout(done, 10000);
            this.previewImage.onload = done;
            this.previewImage.onerror = done;
            this.previewImage.src = `/api/ha-video-source/${entryId}/img/${cleanImagePath}${sep}token=${token}&time=${new Date().toISOString()}`;
        };

        scheduleNext(0);
    }

    postMessage(key, value, attempt = 0) {
        if (!this.iframe) {
            return;
        }
        if (!this.iframe.contentWindow) {
            if (attempt < 3) {
                setTimeout(() => this.postMessage(key, value, attempt + 1), 500);
            }
        } else {
            this.iframe.contentWindow.postMessage({ key, value }, window.location.origin);
        }
    }

    toggleFullscreen(e) {
        e?.preventDefault();
        e?.stopPropagation();
        this.fullscreen = this.fullscreen ? false : true;
        const wasAutoToggled = this.fullScreenAutoToggled;
        if (this.fullscreen) {
            activeFullscreenCards.add(this);
            if (e) {
                this.mute = false;
                this.fullScreenAutoToggled = false;
            }
            const key = (this.fullScreenAutoToggled || !e) ? 'autofullscreen' : 'fullscreen';
            if (this.hasImagePreview()) {
                this.stopPreviewLoop();
                this.ensureIframe();
            } else {
                this.postMessage(key, true);
                this.postMessage('mute', this.mute);
            }
        } else {
            activeFullscreenCards.delete(this);
            if (this.talking) {
                this.talking = false;
                this.postMessage('two_way_audio', false);
            }
            this.mute = true;
            this.fullScreenAutoToggled = false;
            this.ongoingEvents.forEach(event => {
                event.show = false;
                this.dismissedEvents.add(event.entity); // remember user dismissed this event
            });
            const key = (wasAutoToggled && !e) ? 'autofullscreen' : 'fullscreen';
            if (this.hasImagePreview()) {
                this.destroyIframe();
                this.startPreviewLoop();
            } else {
                this.postMessage(key, false);
                this.postMessage('mute', true);
            }
        }
        window.dispatchEvent(new CustomEvent('video-source-fullscreen-change'));
        this.requestUpdate();
    }

    controlsClicked(e) {
        e.preventDefault();
        e.stopPropagation();
    }

    toggleMute() {
        this.mute = this.mute ? false : true;
        this.postMessage('mute', this.mute);
        this.requestUpdate();
    }

    restartVideo(e) {
        e?.preventDefault();
        e?.stopPropagation();
        this.postMessage('restart', true);
    }

    // Two-way audio needs the option enabled on the card AND a source that supports it
    // (go2rtc). What the source supports is reported by the video iframe once it has
    // looked up the integration entry.
    isTwoWayAudioEnabled() {
        return this.config?.two_way_audio === true && this.twoWayAudioSupported === true;
    }

    // Messages sent back from the video iframe (capabilities, two-way audio failures).
    onIframeMessage = (e) => {
        if (!this.iframe || e.source !== this.iframe.contentWindow || e.origin !== window.location.origin) {
            return;
        }
        if (e.data?.key === 'muted') {
            // Keep the mute icon in sync with the <video> element's actual muted state
            // (e.g. if the browser rejects unmuted playback and play() falls back to muted).
            const muted = e.data.value === true;
            if (this.fullscreen && this.mute !== muted) {
                this.mute = muted;
                this.requestUpdate();
            }
        } else if (e.data?.key === 'capabilities') {
            this.twoWayAudioSupported = e.data.value?.two_way_audio === true;
            if (this.config?.two_way_audio === true && !this.twoWayAudioSupported) {
                console.warn('video-source-card: "two_way_audio" is only supported by go2rtc integrations and will be ignored for this card.');
            }
            this.requestUpdate();
        } else if (e.data?.key === 'twoWayAudioError') {
            if (this.talking) {
                this.talking = false;
                this.requestUpdate();
            }
            const message = e.data.value || 'Two-way audio is unavailable';
            console.warn(`video-source-card: ${message}`);
            this.dispatchEvent(new CustomEvent('hass-notification', {
                detail: { message },
                bubbles: true,
                composed: true,
            }));
        }
    };

    onFullscreenChange = () => {
        const otherFullscreen = activeFullscreenCards.size > 0 && !activeFullscreenCards.has(this);
        if (this.hasImagePreview()) {
            if (!otherFullscreen && !this.fullscreen && this.playingImagePreview) {
                this.stopPreviewLoop();
                this.startPreviewLoop();
            }
        }
    };

    connectedCallback() {
        super.connectedCallback();
        window.addEventListener('message', this.onIframeMessage);
        window.addEventListener('video-source-fullscreen-change', this.onFullscreenChange);
        if (this.hasUpdated) {
            if (this.shouldUseIframe()) {
                this.ensureIframe();
            } else {
                this.startPreviewLoop();
            }
        }
    }

    disconnectedCallback() {
        window.removeEventListener('message', this.onIframeMessage);
        window.removeEventListener('video-source-fullscreen-change', this.onFullscreenChange);
        if (activeFullscreenCards.delete(this)) {
            window.dispatchEvent(new CustomEvent('video-source-fullscreen-change'));
        }
        if (this.talking) {
            this.talking = false;
            this.postMessage('two_way_audio', false);
        }
        this.stopPreviewLoop();
        this.destroyIframe();
        super.disconnectedCallback();
    }

    startTwoWayAudio(e) {
        if (e?.button !== undefined && e.button !== 0) {
            return; // primary button / touch / pen only
        }
        e?.preventDefault();
        e?.stopPropagation();
        try {
            e?.currentTarget?.setPointerCapture?.(e.pointerId);
        } catch (_) { /* ignore */ }
        if (this.talking) {
            return;
        }
        this.talking = true;
        if (this.mute) {
            this.mute = false;
            this.postMessage('mute', false);
        }
        this.postMessage('two_way_audio', true);
        this.requestUpdate();
    }

    stopTwoWayAudio(e) {
        e?.preventDefault();
        e?.stopPropagation();
        if (e?.pointerId !== undefined) {
            try {
                e?.currentTarget?.releasePointerCapture?.(e.pointerId);
            } catch (_) { /* ignore */ }
        }
        if (!this.talking) {
            return;
        }
        this.talking = false;
        this.postMessage('two_way_audio', false);
        this.requestUpdate();
    }

    preventContextMenu(e) {
        e?.preventDefault();
        e?.stopPropagation();
    }

    firstUpdated() {
        if (this.shouldUseIframe()) {
            this.ensureIframe();
        } else {
            this.startPreviewLoop();
        }
    }

    configToQs(overrides = {}) {
        const tag = new URL(import.meta.url).searchParams.get('hacstag') || '13';
        const cfg = { ...(this.config || {}), ...overrides };
        return `?v=${encodeURIComponent(tag)}&config=${btoa(JSON.stringify(cfg))}`;
    }

    setConfig(config) {
        if (!config.resource) {
            throw new Error("You need to define a resource");
        }
        if (config.source !== undefined) {
            console.warn('video-source-card: "source" is no longer a card option. Whether a card uses MediaMTX or go2rtc is now chosen when you set up the integration; use "entry_id" to pick which integration entry the card uses. The option is ignored.');
            const { source, ...rest } = config;
            config = rest;
        }
        if (config.preview !== undefined) {
            console.warn('video-source-card: "preview" is no longer a card option. Specify "image_path" (e.g. "/img/camera.jpg") to enable image preview mode. The option is ignored.');
            const { preview, ...rest } = config;
            config = rest;
        }
        if (config.two_way_audio !== undefined && typeof config.two_way_audio !== 'boolean') {
            throw new Error('"two_way_audio" must be true or false');
        }
        if (config.intercom) {
            this.intercomConfig = { ...{ display: 'single' }, ...config.intercom };
        }
        if (config.aspect_ratio !== undefined && !this.normalizeAspectRatio(config.aspect_ratio)) {
            console.warn(`video-source-card: unsupported aspect_ratio "${config.aspect_ratio}", expected "4:3" or "16:9". Falling back to 16:9.`);
        }
        this.config = config;
    }

    // The height of your card. Home Assistant uses this to automatically
    // distribute all cards over the available columns.
    getCardSize() {
        return 2;
    }

    getActivityBadges() {
        let activities = this.getActivity();
        let unique = activities.map(activity => activity.name || 'Activity').filter((name, i, arr) => arr.indexOf(name) === i);
        return html`
            <div class="activities">
                ${unique.map(name => {
            return html`
                        <div class="activity-badge">${name}</div>
                    `
        })}
            </div>
        `
    }

    // Only "4:3" and "16:9" (and their "/" equivalents) are supported.
    // Returns the CSS aspect-ratio value (e.g. "4 / 3") or null if unsupported.
    normalizeAspectRatio(ar) {
        if (ar === undefined || ar === null || ar === '') return null;
        let key = String(ar).trim();
        return SUPPORTED_ASPECT_RATIOS[key] || null;
    }

    getAspectRatioStyle() {
        let value = this.normalizeAspectRatio(this.config?.aspect_ratio) || SUPPORTED_ASPECT_RATIOS['16:9'];
        return `--video-source-aspect-ratio: ${value};`;
    }

    getName() {
        if (this.config.name) {
            return html`
                <div class="webrtc-video-name">
                    <h3>${this.config.name}</h3>
                </div>
            `
        }
        return null;
    }

    static get styles() {
        return css`
        .webrtc-video {
            position: relative;
            overflow: hidden;
            background-color: rgba(0, 0, 0, 1);
            border-radius: 10px;
        }
        .webrtc-video.fullscreen {
            position: fixed;
            top: 0;
            bottom: 0;
            left: 0;
            right: 0;
            z-index: 100;
            border-radius: 0;
        }
        .webrtc-video.fullscreen.ongoing-event {
            z-index: 200;
        }
        .webrtc-video.activity {
            -webkit-animation: activity 1s ease-in-out infinite;
            animation: activity 1s ease-in-out infinite;
        }
        .webrtc-video-container {
            position: relative;
            display: flex;
            align-items: center;
            justify-content: center;
            width: 100%;
            height: 100%;
            overflow: hidden;
            aspect-ratio: var(--video-source-aspect-ratio, 16 / 9);
        }
        .webrtc-video.fullscreen .webrtc-video-container {
            aspect-ratio: unset;
        }
        .webrtc-video-overlay {
            position: absolute;
            z-index: 2;
            top: 0;
            left: 0;
            right: 0;
            bottom: 0;
        }
        .webrtc-video-controls {
            position: absolute;
            top: 0;
            right: 0;
            padding: 10px;
            z-index: 1;
            display: none;
        }
        .webrtc-video.fullscreen .webrtc-video-controls {
            display: block;
            top: 10px;
            top: calc(env(safe-area-inset-top, 0px) + 10px);
            top: calc(max(env(safe-area-inset-top, 0px), var(--safe-area-inset-top, 0px), var(--app-safe-area-inset-top, 0px)) + 10px);
            right: 0;
            right: env(safe-area-inset-right, 0px);
            right: max(env(safe-area-inset-right, 0px), var(--safe-area-inset-right, 0px));
        }
        .webrtc-video-controls button {
            width: 50px;
            height: 50px;
            border-radius: 50%;
            border: 0;
            background-color: rgba(0, 100, 150, 0.7);
            color: white;
            display: block;
            margin-bottom: 10px;
        }
        .webrtc-video-controls button.two-way-audio {
            touch-action: none;
            user-select: none;
            -webkit-user-select: none;
        }
        .webrtc-video-controls button.two-way-audio.talking {
            background-color: rgba(200, 40, 40, 0.85);
        }
        .webrtc-video-controls ha-intercom-card {
            margin-bottom: 10px;
        }
        .webrtc-video-name {
            position: absolute;
            left: 0;
            right: 0;
            bottom: 0;
            text-align: center;
            background: rgba(0, 0, 0, 0.3);
            color: white;
            padding: 10px 20px;
            z-index: 1;
        }
        .webrtc-video.fullscreen .webrtc-video-name {
            padding-bottom: 10px;
            padding-bottom: calc(10px + env(safe-area-inset-bottom, 0px));
            padding-bottom: calc(10px + max(env(safe-area-inset-bottom, 0px), var(--safe-area-inset-bottom, 0px), var(--app-safe-area-inset-bottom, 0px)));
        }
        .activities {
            position: absolute;
            top: 0;
            left: 0;
            padding: 10px;
            z-index: 1;
            display: none;
        }
        .webrtc-video.fullscreen .activities {
            top: 10px;
            top: calc(env(safe-area-inset-top, 0px) + 10px);
            top: calc(max(env(safe-area-inset-top, 0px), var(--safe-area-inset-top, 0px), var(--app-safe-area-inset-top, 0px)) + 10px);
            left: 0;
            left: env(safe-area-inset-left, 0px);
            left: max(env(safe-area-inset-left, 0px), var(--safe-area-inset-left, 0px));
        }
        .webrtc-video.activity .activities {
            display: block;
        }
        .activities .activity-badge {
            font-size: 12px;
            margin-bottom: 5px;
            padding: 0px 4px;
            background-color: orange;
            color: white;
            border-radius: 4px;
        }
        h3 {
            margin: 0;
        }
        iframe,
        .preview-image {
            width: 100%;
            height: 100%;
            max-width: 100%;
            max-height: 100%;
            border: none;
            display: block;
            pointer-events: none;
        }
        .preview-image:not([src]),
        .preview-image[src=""] {
            display: none;
        }
        @-webkit-keyframes activity {
            from, to {
                box-shadow: 0 0 3px 1px transparent
            }
            50% {
                box-shadow: 0 0 3px 1px red
            }
        }
        @keyframes activity {
            from, to {
                box-shadow: 0 0 3px 1px transparent
            }
            50% {
                box-shadow: 0 0 3px 1px red
            }
        }
        `;
    }
}

if (!customElements.get("video-source-card")) {
    customElements.define("video-source-card", VideoSourceCard);
}
