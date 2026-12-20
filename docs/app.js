(() => {
  "use strict";

  const DAY_COLORS = {
    1: "#B54834",
    2: "#3B6E52",
    3: "#2E4F6E",
    4: "#A66E2E",
  };

  const SPEEDS_MS = [4000, 5000, 7000, 9000];

  const state = {
    data: null,
    activeDay: "all",
    activePersonTab: "all",
    personTabs: [],
    visiblePhotos: [],
    lightboxIndex: 0,
    lightboxOpen: false,
    isPlaying: false,
    speedIdx: 1, // default 5s
    slideTimer: null,
    map: null,
    mapInteractive: false,
    markersByChapter: {},
    routeLayersByDay: {},
    activeMapDay: null,
    activeSpotIndex: null,
    mapSpots: [],
  };

  // DOM helpers
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function formatTime(takenAt) {
    if (!takenAt) return "";
    // "2026-12-03 19:49:27" -> "12.03 19:49"
    const m = takenAt.match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})/);
    if (!m) return takenAt;
    return `${m[2]}.${m[3]} ${m[4]}:${m[5]}`;
  }

  function formatFullTime(takenAt) {
    if (!takenAt) return "";
    const m = takenAt.match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})/);
    if (!m) return takenAt;
    return `${m[1]}.${m[2]}.${m[3]} ${m[4]}:${m[5]}`;
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // ================= INIT =================
  async function init() {
    try {
      const res = await fetch(`./data.json?v=sister158_${Date.now()}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      state.data = await res.json();

      renderHero(state.data.trip);
      state.personTabs = state.data.trip.person_tabs || [];
      renderPeopleTabs(state.personTabs);
      initTravelFilm();
      initMap(state.data.chapters, state.data.routes || {});
      renderTimeline();
      bindEvents();
    } catch (err) {
      console.error("Failed to load data.json:", err);
      const container = $("#timelineContainer");
      if (container) {
        container.innerHTML = `
          <div class="loading-state">
            데이터를 불러오지 못했습니다. 로컬에서 보실 때는 <code>python -m http.server</code>로 열어주세요.
          </div>`;
      }
    }
  }

  // ================= HERO =================
  function renderHero(trip) {
    $("#heroTitle").textContent = trip.title;
    $("#heroKoTitle").textContent = trip.title_ko;
    $("#heroPeriod").textContent = trip.period;
    $("#heroCaption").textContent = trip.hero_caption;
    $("#statDays").textContent = String(trip.total_days);
    $("#statSpots").textContent = String(trip.total_spots);
    $("#statPhotos").textContent = String(trip.total_photos);

    const heroBg = $("#heroBg");
    heroBg.style.backgroundImage = `url("${trip.hero_image}")`;
    if (trip.hero_image_hd) {
      const hdPre = new Image();
      hdPre.onload = () => {
        heroBg.style.backgroundImage = `url("${trip.hero_image_hd}")`;
      };
      hdPre.src = trip.hero_image_hd;
    }
    requestAnimationFrame(() => {
      $(".hero").classList.add("is-loaded");
    });
  }

  // ================= SPECIAL TRAVEL FILM (HLS + MP4 FALLBACK) =================
  function initTravelFilm() {
    const video = $("#travelFilmVideo");
    const overlay = $("#filmPlayOverlay");
    if (!video) return;

    const hlsUrl = "./assets/video/film.m3u8";
    const mp4FallbackUrl =
      "https://github.com/vulkanuslee-afk/kobe-osaka-memory/releases/download/v1.0-film/kobe-osaka-2026-film-fhd.mp4";

    if (window.Hls && window.Hls.isSupported()) {
      const hls = new window.Hls({
        enableWorker: true,
        maxBufferLength: 24,
        maxMaxBufferLength: 48,
      });
      hls.loadSource(hlsUrl);
      hls.attachMedia(video);
      hls.on(window.Hls.Events.ERROR, (_ev, data) => {
        if (data?.fatal && data.type === window.Hls.ErrorTypes.NETWORK_ERROR) {
          hls.destroy();
          video.src = mp4FallbackUrl;
        }
      });
    } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = hlsUrl;
    } else {
      video.src = mp4FallbackUrl;
    }

    if (overlay) {
      overlay.addEventListener("click", () => {
        overlay.classList.add("is-hidden");
        const p = video.play();
        if (p && typeof p.catch === "function") {
          p.catch(() => {
            overlay.classList.remove("is-hidden");
          });
        }
      });

      video.addEventListener("play", () => {
        overlay.classList.add("is-hidden");
      });

      video.addEventListener("ended", () => {
        const lbl = overlay.querySelector(".film-play-label");
        if (lbl) lbl.textContent = "하이라이트 영상 다시 보기";
        overlay.classList.remove("is-hidden");
      });
    }
  }

  // ================= INTERACTIVE MAP =================
  function initMap(chapters, routes) {
    const mapEl = $("#travelMap");
    if (!mapEl || typeof L === "undefined") return;

    const map = L.map(mapEl, {
      scrollWheelZoom: false,
      dragging: false,
      touchZoom: false,
      boxZoom: false,
      doubleClickZoom: true,
      tap: false,
    });
    state.map = map;
    setMapInteractive(false);

    const toggleBtn = $("#mapInteractToggle");
    if (toggleBtn) {
      toggleBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        setMapInteractive(!state.mapInteractive);
      });
    }

    // Auto-relock map when user clicks/taps outside so vertical scrolling never gets stuck again
    document.addEventListener("pointerdown", (ev) => {
      if (!state.mapInteractive) return;
      const frame = $("#mapFrame");
      if (frame && !frame.contains(ev.target)) {
        setMapInteractive(false);
      }
    });

    // Korean-labeled HiDPI map tiles (고베시, 오사카시, 우메다, 오사카성 등 한글 지명 표시)
    L.tileLayer("https://mt{s}.google.com/vt/lyrs=m&hl=ko&gl=KR&x={x}&y={y}&z={z}&scale=2", {
      subdomains: ["0", "1", "2", "3"],
      attribution: "&copy; Google Maps (한국어 지도)",
      maxZoom: 19,
    }).addTo(map);

    // 1. Draw real Google Timeline curved routes per day (with crisp white halo casing)
    const routeDays = Object.keys(routes).sort();
    if (routeDays.length > 0) {
      routeDays.forEach((dayKey) => {
        const r = routes[dayKey];
        const coords = r?.coordinates || [];
        if (coords.length < 2) return;
        const dNum = Number(dayKey);
        const color = DAY_COLORS[dNum] || "#2C353D";

        const casing = L.polyline(coords, {
          color: "#FFFDFA",
          weight: 6,
          opacity: 0.85,
          lineCap: "round",
          lineJoin: "round",
        }).addTo(map);

        const line = L.polyline(coords, {
          color,
          weight: 3.4,
          opacity: 0.92,
          lineCap: "round",
          lineJoin: "round",
        }).addTo(map);

        line.bindTooltip(`Day ${dNum} 실제 이동 동선 (약 ${r.distance_km} km)`, {
          sticky: true,
          direction: "top",
        });

        state.routeLayersByDay[dNum] = { casing, line, coords };
      });
    }

    // 2. Place numbered chapter markers on top of the real route tracks
    const spots = chapters.filter((c) => c.show_on_map && c.lat && c.lng);
    state.mapSpots = spots;

    const fallbackLatLngs = [];
    spots.forEach((ch, idx) => {
      const ll = [ch.lat, ch.lng];
      fallbackLatLngs.push(ll);

      const icon = L.divIcon({
        className: "custom-pin-wrapper",
        html: `<div class="custom-pin pin-d${ch.day}">${idx + 1}</div>`,
        iconSize: [30, 30],
        iconAnchor: [15, 15],
        popupAnchor: [0, -16],
      });

      const marker = L.marker(ll, { icon, zIndexOffset: 200 }).addTo(map);
      const dayColor = DAY_COLORS[ch.day] || "#B54834";

      const popupHtml = `
        <div class="map-popup-card">
          <img class="map-popup-img" src="${escapeHtml(ch.cover_image)}" alt="${escapeHtml(ch.place_short)}" />
          <div class="map-popup-body">
            <span class="map-popup-badge" style="background:${dayColor}">${idx + 1}번 코스 &middot; DAY ${ch.day} &middot; ${ch.photo_count}장</span>
            <h3 class="map-popup-title">${escapeHtml(ch.place_short)}</h3>
            <p class="map-popup-route">${escapeHtml(ch.route_from_to || ch.place_short)}</p>
            <p class="map-popup-transport">${escapeHtml(ch.transport || "")}${ch.time_range ? ` · ${escapeHtml(ch.time_range)}` : ""}</p>
            <p class="map-popup-sub">${escapeHtml(ch.journey_desc || ch.subtitle)}</p>
            <button type="button" class="map-popup-btn" data-jump-chapter="${escapeHtml(ch.id)}">
              이 장소 사진 보기 &darr;
            </button>
          </div>
        </div>
      `;

      marker.bindPopup(popupHtml, { maxWidth: 270, closeButton: true });
      marker.on("click", () => {
        selectMapSpot(idx, false);
      });
      state.markersByChapter[ch.id] = marker;
    });

    renderRouteStopPills(spots);

    // Fallback dotted line only if real Timeline routes were not provided
    if (routeDays.length === 0 && fallbackLatLngs.length > 1) {
      L.polyline(fallbackLatLngs, {
        color: "#2C353D",
        weight: 2.6,
        opacity: 0.72,
        dashArray: "6, 8",
        lineCap: "round",
      }).addTo(map);
    }

    fitMapRegion("all");

    // Delegate popup jump button clicks
    map.on("popupopen", (e) => {
      const btn = e.popup.getElement()?.querySelector("[data-jump-chapter]");
      if (btn) {
        btn.addEventListener("click", () => {
          const chId = btn.getAttribute("data-jump-chapter");
          setMapInteractive(false);
          jumpToChapter(chId);
        });
      }
    });
  }

  function setMapInteractive(enabled) {
    state.mapInteractive = Boolean(enabled);
    const map = state.map;
    const frame = $("#mapFrame");
    const toggleBtn = $("#mapInteractToggle");

    if (map) {
      if (state.mapInteractive) {
        map.dragging.enable();
        map.touchZoom.enable();
        map.scrollWheelZoom.enable();
      } else {
        map.dragging.disable();
        map.touchZoom.disable();
        map.scrollWheelZoom.disable();
      }
    }

    if (frame) {
      frame.classList.toggle("is-scroll-locked", !state.mapInteractive);
    }

    if (toggleBtn) {
      toggleBtn.classList.toggle("is-unlocked", state.mapInteractive);
      toggleBtn.setAttribute("aria-pressed", String(state.mapInteractive));
      const iconEl = toggleBtn.querySelector(".map-toggle-icon");
      const textEl = toggleBtn.querySelector(".map-toggle-text");
      if (iconEl) iconEl.textContent = state.mapInteractive ? "🔒" : "🔓";
      if (textEl) textEl.textContent = state.mapInteractive ? "지도 잠금 (스크롤 편하게)" : "지도 이동 켜기";
    }
  }

  function renderRouteStopPills(spots) {
    const pillsEl = $("#routeStopPills");
    if (!pillsEl || !spots.length) return;
    pillsEl.innerHTML = spots
      .map((ch, idx) => {
        const color = DAY_COLORS[ch.day] || "#B54834";
        return `
          <button type="button" class="route-stop-pill" data-spot-idx="${idx}" role="tab" aria-selected="false">
            <span class="route-stop-num" style="background:${color}">${idx + 1}</span>
            <span>${escapeHtml(ch.place_short)}</span>
          </button>
        `;
      })
      .join("");

    pillsEl.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-spot-idx]");
      if (!btn) return;
      selectMapSpot(Number(btn.dataset.spotIdx), true);
    });
  }

  function selectMapSpot(idx, panMap = true) {
    const spots = state.mapSpots;
    if (!spots.length || idx < 0 || idx >= spots.length) return;
    state.activeSpotIndex = idx;
    const ch = spots[idx];
    const dayColor = DAY_COLORS[ch.day] || "#B54834";

    $$(".route-stop-pill").forEach((pill) => {
      const isMatch = Number(pill.dataset.spotIdx) === idx;
      pill.classList.toggle("is-active", isMatch);
      pill.setAttribute("aria-selected", String(isMatch));
    });

    // Highlight that day's real curved route softly without overriding zoom
    Object.entries(state.routeLayersByDay).forEach(([dKey, layers]) => {
      const d = Number(dKey);
      const isFocus = d === ch.day;
      layers.casing.setStyle({ opacity: isFocus ? 0.9 : 0.25, weight: isFocus ? 6.5 : 4 });
      layers.line.setStyle({ opacity: isFocus ? 0.96 : 0.28, weight: isFocus ? 3.8 : 2.2 });
      if (isFocus) {
        layers.casing.bringToFront();
        layers.line.bringToFront();
      }
    });

    if (panMap && state.map) {
      const marker = state.markersByChapter[ch.id];
      state.map.flyTo([ch.lat, ch.lng], Math.max(state.map.getZoom(), 13), { duration: 0.65 });
      if (marker) {
        setTimeout(() => marker.openPopup(), 350);
      }
    }

    const card = $("#routeDetailCard");
    if (!card) return;
    card.hidden = false;
    card.innerHTML = `
      <img class="route-detail-thumb" src="${escapeHtml(ch.cover_image)}" alt="${escapeHtml(ch.place_short)}" />
      <div class="route-detail-body">
        <div class="route-detail-top">
          <span class="route-detail-badge" style="background:${dayColor}">${idx + 1}번 코스 · DAY ${ch.day}</span>
          <span class="route-detail-meta">${escapeHtml(ch.transport || "")}${ch.time_range ? ` · ${escapeHtml(ch.time_range)}` : ""} · ${ch.photo_count}장</span>
        </div>
        <h3 class="route-detail-path">${escapeHtml(ch.route_from_to || ch.place_short)}</h3>
        <p class="route-detail-desc">${escapeHtml(ch.journey_desc || ch.summary)}</p>
        <div class="route-detail-actions">
          <button type="button" class="route-action-btn" id="routePrevBtn" ${idx === 0 ? "disabled" : ""}>&larr; 이전</button>
          <button type="button" class="route-action-btn" id="routeNextBtn" ${idx === spots.length - 1 ? "disabled" : ""}>다음 &rarr;</button>
          <button type="button" class="route-action-btn is-primary" id="routeJumpBtn">이 장소 사진 보기 &darr;</button>
        </div>
      </div>
    `;

    $("#routePrevBtn")?.addEventListener("click", () => selectMapSpot(idx - 1, true));
    $("#routeNextBtn")?.addEventListener("click", () => selectMapSpot(idx + 1, true));
    $("#routeJumpBtn")?.addEventListener("click", () => jumpToChapter(ch.id));
  }

  function highlightMapDay(dayNumOrNull) {
    state.activeMapDay = dayNumOrNull;
    $$(".legend-btn").forEach((btn) => {
      btn.classList.toggle("is-active", Number(btn.dataset.mapDay) === dayNumOrNull);
    });

    Object.entries(state.routeLayersByDay).forEach(([dKey, layers]) => {
      const d = Number(dKey);
      const isFocus = dayNumOrNull === null || d === dayNumOrNull;
      layers.casing.setStyle({ opacity: isFocus ? 0.88 : 0.2, weight: isFocus ? 6.5 : 4 });
      layers.line.setStyle({ opacity: isFocus ? 0.96 : 0.22, weight: isFocus ? 3.8 : 2.2 });
      if (dayNumOrNull !== null && d === dayNumOrNull) {
        layers.casing.bringToFront();
        layers.line.bringToFront();
      }
    });

    if (dayNumOrNull !== null && state.routeLayersByDay[dayNumOrNull]) {
      const bounds = L.latLngBounds(state.routeLayersByDay[dayNumOrNull].coords);
      state.map.fitBounds(bounds, { padding: [40, 40], maxZoom: 15 });
    }
  }

  function fitMapRegion(region) {
    if (!state.map || !state.mapSpots.length) return;
    highlightMapDay(null);
    const filtered =
      region === "all"
        ? state.mapSpots
        : state.mapSpots.filter((s) => s.city === region);

    if (!filtered.length) return;
    const pts = filtered.map((s) => [s.lat, s.lng]);
    if (region === "all") {
      Object.values(state.routeLayersByDay).forEach((l) => {
        l.coords.forEach((c) => pts.push(c));
      });
    }
    const bounds = L.latLngBounds(pts);
    state.map.fitBounds(bounds, { padding: [42, 42], maxZoom: 14 });
  }

  function getActivePersonTabObj() {
    return (
      state.personTabs.find((t) => t.id === state.activePersonTab) || {
        id: "all",
        label: "전체",
        match: "all_photos",
        people: [],
        count: state.data ? state.data.photos.length : 0,
      }
    );
  }

  function photoMatchesPersonTab(photo, tabObj) {
    if (!tabObj || tabObj.match === "all_photos") return true;
    const ppl = photo.people || [];
    const target = tabObj.people || [];
    if (tabObj.match === "includes") {
      return target.every((name) => ppl.includes(name));
    }
    if (tabObj.match === "contains_all") {
      return target.every((name) => ppl.includes(name));
    }
    if (tabObj.match === "exact") {
      return ppl.length === target.length && target.every((name) => ppl.includes(name));
    }
    return true;
  }

  function renderPeopleTabs(tabs) {
    if (!tabs.length) return;
    const html = tabs
      .map((t, idx) => {
        const classes = [
          "person-tab",
          t.kind === "group" ? "is-group" : "",
          idx === 0 ? "is-active" : "",
        ]
          .filter(Boolean)
          .join(" ");
        return `<button type="button" class="${classes}" data-tab-id="${escapeHtml(t.id)}" role="tab" aria-selected="${idx === 0 ? "true" : "false"}"><span>${escapeHtml(t.label)}</span><span class="person-count">${t.count}</span></button>`;
      })
      .join("");

    const navContainer = $("#peopleTabs");
    if (navContainer) navContainer.innerHTML = html;

    const boardContainer = $("#peopleBoard");
    if (boardContainer) boardContainer.innerHTML = html;
  }

  function jumpToChapter(chapterId) {
    const ch = state.data.chapters.find((c) => c.id === chapterId);
    if (!ch) return;

    let changed = false;
    if (state.activePersonTab !== "all") {
      state.activePersonTab = "all";
      syncPersonTabsUI();
      changed = true;
    }
    if (state.activeDay !== "all" && Number(state.activeDay) !== ch.day) {
      state.activeDay = String(ch.day);
      syncDayTabsUI();
      changed = true;
    }
    if (changed) renderTimeline();

    const target = document.getElementById(`chapter-${chapterId}`);
    if (target) {
      target.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  // ================= TIMELINE =================
  function syncDayTabsUI() {
    $$(".day-tab").forEach((tab) => {
      const isMatch = tab.dataset.day === state.activeDay;
      tab.classList.toggle("is-active", isMatch);
      tab.setAttribute("aria-selected", String(isMatch));
    });
  }

  function syncPersonTabsUI() {
    $$(".person-tab").forEach((tab) => {
      const isMatch = tab.dataset.tabId === state.activePersonTab;
      tab.classList.toggle("is-active", isMatch);
      tab.setAttribute("aria-selected", String(isMatch));
      if (isMatch && tab.closest("#peopleTabs")) {
        tab.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
      }
    });
  }

  function setActiveDay(dayVal) {
    state.activeDay = dayVal;
    syncDayTabsUI();
    renderTimeline();
  }

  function setActivePersonTab(tabId) {
    state.activePersonTab = tabId;
    const tabObj = getActivePersonTabObj();
    // If current day filter has 0 photos for this tab, switch day to 'all' automatically
    if (tabId !== "all" && state.activeDay !== "all") {
      const hasInCurrentDay = state.data.photos.some(
        (p) => p.day === Number(state.activeDay) && photoMatchesPersonTab(p, tabObj)
      );
      if (!hasInCurrentDay) {
        state.activeDay = "all";
        syncDayTabsUI();
      }
    }
    syncPersonTabsUI();
    renderTimeline();
  }

  function setActivePersonByName(name) {
    const found = state.personTabs.find(
      (t) => t.kind === "single" && t.people.length === 1 && t.people[0] === name
    );
    setActivePersonTab(found ? found.id : "all");
  }

  function renderTimeline() {
    const dayVal = state.activeDay;
    const tabObj = getActivePersonTabObj();
    const isFilteredPerson = tabObj.id !== "all";
    const container = $("#timelineContainer");

    const rawChapters =
      dayVal === "all"
        ? state.data.chapters
        : state.data.chapters.filter((c) => c.day === Number(dayVal));

    const chapters = rawChapters
      .map((ch) => {
        const filteredPhotos = isFilteredPerson
          ? ch.photos.filter((p) => photoMatchesPersonTab(p, tabObj))
          : ch.photos;
        return { ...ch, photos: filteredPhotos };
      })
      .filter((ch) => ch.photos.length > 0);

    // Update visible photo list for Lightbox & Slideshow
    const visiblePhotos = [];
    chapters.forEach((ch) => {
      ch.photos.forEach((p) => visiblePhotos.push(p));
    });
    state.visiblePhotos = visiblePhotos;

    // Update heading
    const dInfoSel = dayVal !== "all" ? state.data.trip.days.find((d) => d.day === Number(dayVal)) : null;
    if (isFilteredPerson && dayVal === "all") {
      $("#timelineHeading").textContent = `${tabObj.label} 사진 모음`;
      $("#timelineSubheading").textContent =
        visiblePhotos.length > 0
          ? `총 ${visiblePhotos.length}장의 순간들 · 슬라이드쇼 버튼을 누르면 이 사진들만 고화질로 자동 재생됩니다.`
          : `${tabObj.label} 사진이 추가되면 이곳에 자동으로 모아집니다.`;
    } else if (isFilteredPerson && dayVal !== "all") {
      $("#timelineHeading").textContent = `${tabObj.label} · Day ${dayVal}`;
      $("#timelineSubheading").textContent = `${dInfoSel ? dInfoSel.date : ""} (${visiblePhotos.length}장)`;
    } else if (dayVal === "all") {
      $("#timelineHeading").textContent = "일차별 여행 스토리";
      $("#timelineSubheading").textContent = `총 ${visiblePhotos.length}장의 선별된 순간들 · 사진을 누르면 원본 고화질로 크게 볼 수 있습니다.`;
    } else {
      $("#timelineHeading").textContent = `Day ${dayVal} · ${dInfoSel ? dInfoSel.date : ""}`;
      $("#timelineSubheading").textContent = `${dInfoSel ? dInfoSel.theme : ""} (${visiblePhotos.length}장)`;
    }

    if (chapters.length === 0) {
      if (dayVal !== "all") {
        container.innerHTML = `
          <div class="empty-filter-state">
            <p>선택하신 조건(Day ${escapeHtml(dayVal)} · ${escapeHtml(tabObj.label)})에 해당하는 사진이 없습니다.</p>
            <button type="button" class="empty-reset-btn" id="emptyResetDayBtn">${escapeHtml(tabObj.label)} 전체 일차 보기</button>
          </div>
        `;
        $("#emptyResetDayBtn")?.addEventListener("click", () => setActiveDay("all"));
      } else {
        container.innerHTML = `
          <div class="empty-filter-state">
            <p>현재 등록된 사진 중 <strong>${escapeHtml(tabObj.label)}</strong> 둘만의 사진이 아직 없습니다.<br />추후 셀렉한 사진을 추가하면 이 탭에 자동으로 표시됩니다.</p>
            <button type="button" class="empty-reset-btn" id="emptyToGroupBtn">모두 함께 찍은 사진 보기</button>
          </div>
        `;
        $("#emptyToGroupBtn")?.addEventListener("click", () => setActivePersonTab("group_all"));
      }
      return;
    }

    const dayInfoMap = {};
    state.data.trip.days.forEach((d) => {
      dayInfoMap[d.day] = d;
    });

    let lastDay = null;
    let globalChapterIdx = 0;
    const chapterIndexMap = {};
    state.data.chapters.forEach((c, i) => {
      chapterIndexMap[c.id] = i + 1;
    });

    const htmlParts = [];
    let photoFlatIdx = 0;

    chapters.forEach((ch) => {
      if (ch.day !== lastDay) {
        lastDay = ch.day;
        const dInfo = dayInfoMap[ch.day];
        htmlParts.push(`
          <div class="day-divider-banner" data-day-banner="${ch.day}">
            <div class="day-divider-left">
              <span class="day-divider-num" style="color:${DAY_COLORS[ch.day]}">DAY ${ch.day}</span>
              <span class="day-divider-date">${escapeHtml(dInfo ? dInfo.date : ch.date)}</span>
            </div>
            <p class="day-divider-theme">${escapeHtml(dInfo ? dInfo.theme : "")}</p>
          </div>
        `);
      }

      globalChapterIdx = chapterIndexMap[ch.id];
      const chNumStr = String(globalChapterIdx).padStart(2, "0");
      const dayColor = DAY_COLORS[ch.day] || "#B54834";
      const gridCountClass = ch.photos.length === 2 ? "count-2" : ch.photos.length === 4 ? "count-4" : "";

      const cardsHtml = ch.photos
        .map((photo, idxInCh) => {
          const currentIdx = photoFlatIdx++;
          const isFeature = idxInCh === 0 && ch.photos.length >= 3 && photo.orientation === "landscape";
          const isPortrait = !isFeature && photo.orientation === "portrait";
          const cardClasses = [
            "photo-card",
            isFeature ? "is-feature" : "",
            isPortrait ? "is-portrait" : "",
          ]
            .filter(Boolean)
            .join(" ");

          const peopleChipsHtml =
            photo.people && photo.people.length
              ? `<div class="photo-people-tags">${photo.people
                  .map(
                    (name) =>
                      `<button type="button" class="person-chip" data-filter-person="${escapeHtml(name)}">${escapeHtml(name)}</button>`
                  )
                  .join("")}</div>`
              : "";

          return `
            <figure class="${cardClasses}">
              <button type="button" class="photo-thumb-btn" data-photo-idx="${currentIdx}" aria-label="${escapeHtml(photo.caption)}">
                <img
                  src="${escapeHtml(photo.image_path)}"
                  alt="${escapeHtml(photo.place_short)} — ${escapeHtml(photo.caption)}"
                  width="${photo.width}"
                  height="${photo.height}"
                  loading="lazy"
                  decoding="async"
                />
                <span class="photo-time-pill">${escapeHtml(formatTime(photo.taken_at))}</span>
                ${photo.gps_estimated ? `<span class="photo-est-pill" title="EXIF GPS 없음 · 촬영 시각 기준 위치 추정">위치 추정</span>` : ""}
              </button>
              <figcaption class="photo-caption-box">
                <p class="photo-caption">${escapeHtml(photo.caption)}</p>
                ${peopleChipsHtml}
              </figcaption>
            </figure>
          `;
        })
        .join("");

      htmlParts.push(`
        <article class="chapter" id="chapter-${escapeHtml(ch.id)}">
          <header class="chapter-head">
            <div class="chapter-meta-row">
              <span class="chapter-num">${chNumStr}</span>
              <span class="place-badge">
                <span class="place-badge-dot" style="background:${dayColor}"></span>
                <span>${escapeHtml(ch.place_name)}</span>
              </span>
            </div>
            <h3 class="chapter-subtitle">${escapeHtml(ch.subtitle)}</h3>
            <p class="chapter-summary">${escapeHtml(ch.summary)}</p>
          </header>
          <div class="photo-grid ${gridCountClass}">
            ${cardsHtml}
          </div>
        </article>
      `);
    });

    container.innerHTML = htmlParts.join("");
  }

  // ================= LIGHTBOX & SLIDESHOW =================
  function openLightbox(index, autoPlay = false) {
    if (!state.visiblePhotos.length) return;
    const filmVideo = $("#travelFilmVideo");
    if (filmVideo && !filmVideo.paused) filmVideo.pause();
    state.lightboxIndex = Math.max(0, Math.min(index, state.visiblePhotos.length - 1));
    state.lightboxOpen = true;

    const lb = $("#lightbox");
    lb.classList.add("is-open");
    lb.setAttribute("aria-hidden", "false");
    document.body.style.overflow = "hidden";

    renderLightboxPhoto();
    if (autoPlay) {
      startSlideshow();
    } else {
      stopSlideshow();
    }
  }

  function closeLightbox() {
    stopSlideshow();
    state.lightboxOpen = false;
    const lb = $("#lightbox");
    lb.classList.remove("is-open");
    lb.setAttribute("aria-hidden", "true");
    document.body.style.overflow = "";
  }

  function renderLightboxPhoto() {
    const photos = state.visiblePhotos;
    if (!photos.length) return;
    const p = photos[state.lightboxIndex];
    const reqToken = `${state.lightboxIndex}:${p.id}`;

    const img = $("#lbImage");
    img.dataset.reqToken = reqToken;
    img.style.opacity = "0.35";
    // Show fast cached WebP immediately, then seamlessly upgrade to full-res HD JPG
    img.src = p.image_path;
    img.alt = p.caption;
    img.onload = () => {
      img.style.opacity = "1";
    };

    const hdSrc = p.hd_image_path || p.image_path;
    if (p.hd_image_path) {
      const hdImg = new Image();
      hdImg.onload = () => {
        if (img.dataset.reqToken === reqToken && state.lightboxOpen) {
          img.src = hdSrc;
          img.style.opacity = "1";
        }
      };
      hdImg.src = hdSrc;
    }

    const dlBtn = $("#lbDownloadBtn");
    if (dlBtn) {
      dlBtn.href = hdSrc;
      dlBtn.download = `KobeOsaka2026_${p.id}.jpg`;
    }

    $("#lbCounter").textContent = `${state.lightboxIndex + 1} / ${photos.length}`;
    const badge = $("#lbDayBadge");
    badge.textContent = `Day ${p.day}`;
    badge.style.background = DAY_COLORS[p.day] || "#B54834";
    $("#lbPlace").textContent = p.place_name;
    $("#lbTime").textContent = formatFullTime(p.taken_at);
    const lbPeople = $("#lbPeople");
    if (lbPeople) {
      lbPeople.innerHTML = (p.people || [])
        .map((n) => `<span class="lb-person-tag">${escapeHtml(n)}</span>`)
        .join("");
    }
    $("#lbEstBadge").hidden = !p.gps_estimated;
    $("#lbCaption").textContent = p.caption;

    // Preload next photo (HD) for seamless transitions
    const nextPhoto = photos[(state.lightboxIndex + 1) % photos.length];
    if (nextPhoto) {
      const pre = new Image();
      pre.src = nextPhoto.hd_image_path || nextPhoto.image_path;
    }

    if (state.isPlaying) {
      restartProgressBar();
    }
  }

  function stepLightbox(delta, userInitiated = false) {
    if (!state.visiblePhotos.length) return;
    if (userInitiated && state.isPlaying) {
      // Keep playing smoothly by resetting timer on manual step
      clearTimeout(state.slideTimer);
    }
    const len = state.visiblePhotos.length;
    state.lightboxIndex = (state.lightboxIndex + delta + len) % len;
    renderLightboxPhoto();
    if (state.isPlaying) {
      scheduleNextSlide();
    }
  }

  function scheduleNextSlide() {
    clearTimeout(state.slideTimer);
    const delay = SPEEDS_MS[state.speedIdx];
    state.slideTimer = setTimeout(() => {
      if (state.isPlaying && state.lightboxOpen) {
        stepLightbox(1, false);
      }
    }, delay);
  }

  function restartProgressBar() {
    const bar = $("#lbProgressBar");
    const delay = SPEEDS_MS[state.speedIdx];
    bar.style.transition = "none";
    bar.style.width = "0%";
    void bar.offsetWidth; // trigger reflow
    bar.style.transition = `width ${delay}ms linear`;
    bar.style.width = "100%";
  }

  function resetProgressBar() {
    const bar = $("#lbProgressBar");
    bar.style.transition = "none";
    bar.style.width = "0%";
  }

  function startSlideshow() {
    state.isPlaying = true;
    const btn = $("#lbPlayToggle");
    btn.classList.add("is-playing");
    $("#lbPlayIcon").textContent = "❚❚";
    $("#lbPlayText").textContent = "일시정지";
    restartProgressBar();
    scheduleNextSlide();
  }

  function stopSlideshow() {
    state.isPlaying = false;
    clearTimeout(state.slideTimer);
    const btn = $("#lbPlayToggle");
    btn.classList.remove("is-playing");
    $("#lbPlayIcon").textContent = "▶";
    $("#lbPlayText").textContent = "자동 재생";
    resetProgressBar();
  }

  function cycleSpeed() {
    state.speedIdx = (state.speedIdx + 1) % SPEEDS_MS.length;
    $("#lbSpeedBtn").textContent = `${SPEEDS_MS[state.speedIdx] / 1000}초`;
    if (state.isPlaying) {
      restartProgressBar();
      scheduleNextSlide();
    }
  }

  // ================= EVENTS =================
  function bindEvents() {
    // Day filter tabs
    $$(".day-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        setActiveDay(tab.dataset.day);
        const timeline = $("#timeline-section");
        if (timeline && window.scrollY > timeline.offsetTop - 80) {
          timeline.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      });
    });

    // Map region chips
    $$(".map-focus-group .chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        $$(".map-focus-group .chip").forEach((c) => c.classList.remove("is-active"));
        chip.classList.add("is-active");
        fitMapRegion(chip.dataset.region);
      });
    });

    // Map day route highlight buttons
    $$(".legend-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const dNum = Number(btn.dataset.mapDay);
        if (state.activeMapDay === dNum) {
          fitMapRegion("all");
          $$(".map-focus-group .chip").forEach((c) =>
            c.classList.toggle("is-active", c.dataset.region === "all")
          );
        } else {
          $$(".map-focus-group .chip").forEach((c) => c.classList.remove("is-active"));
          highlightMapDay(dNum);
        }
      });
    });

    // Slideshow launchers
    $("#heroSlideshowBtn").addEventListener("click", () => openLightbox(0, true));
    $("#navSlideshowBtn").addEventListener("click", () => openLightbox(0, true));

    // Person filter tabs (sticky bar + full wrapped board above timeline)
    ["#peopleTabs", "#peopleBoard"].forEach((sel) => {
      const el = $(sel);
      if (!el) return;
      el.addEventListener("click", (e) => {
        const tab = e.target.closest(".person-tab");
        if (!tab) return;
        setActivePersonTab(tab.dataset.tabId);
        const timeline = $("#timeline-section");
        if (timeline && sel === "#peopleTabs") {
          timeline.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      });
    });

    // Photo thumbnail & person chip clicks (delegated)
    $("#timelineContainer").addEventListener("click", (e) => {
      const chip = e.target.closest("[data-filter-person]");
      if (chip) {
        setActivePersonByName(chip.dataset.filterPerson);
        const timeline = $("#timeline-section");
        if (timeline) {
          timeline.scrollIntoView({ behavior: "smooth", block: "start" });
        }
        return;
      }
      const btn = e.target.closest("[data-photo-idx]");
      if (!btn) return;
      openLightbox(Number(btn.dataset.photoIdx), false);
    });

    // Lightbox controls
    $("#lbCloseBtn").addEventListener("click", closeLightbox);
    $("#lbPrevBtn").addEventListener("click", () => stepLightbox(-1, true));
    $("#lbNextBtn").addEventListener("click", () => stepLightbox(1, true));
    $("#lbPlayToggle").addEventListener("click", () => {
      if (state.isPlaying) stopSlideshow();
      else startSlideshow();
    });
    $("#lbSpeedBtn").addEventListener("click", cycleSpeed);

    // Click outside image to close
    $("#lbStage").addEventListener("click", (e) => {
      if (e.target === $("#lbStage") || e.target === $(".lb-figure")) {
        closeLightbox();
      }
    });

    // Keyboard navigation
    document.addEventListener("keydown", (e) => {
      if (!state.lightboxOpen) return;
      if (e.key === "Escape") closeLightbox();
      else if (e.key === "ArrowLeft") stepLightbox(-1, true);
      else if (e.key === "ArrowRight") stepLightbox(1, true);
      else if (e.key === " ") {
        e.preventDefault();
        if (state.isPlaying) stopSlideshow();
        else startSlideshow();
      }
    });

    // Touch swipe for mobile Lightbox
    let touchStartX = 0;
    let touchStartY = 0;
    const stage = $("#lbStage");
    stage.addEventListener(
      "touchstart",
      (e) => {
        if (e.touches.length !== 1) return;
        touchStartX = e.touches[0].clientX;
        touchStartY = e.touches[0].clientY;
      },
      { passive: true }
    );
    stage.addEventListener(
      "touchend",
      (e) => {
        if (e.changedTouches.length !== 1) return;
        const dx = e.changedTouches[0].clientX - touchStartX;
        const dy = e.changedTouches[0].clientY - touchStartY;
        if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.2) {
          if (dx < 0) stepLightbox(1, true);
          else stepLightbox(-1, true);
        }
      },
      { passive: true }
    );
  }

  document.addEventListener("DOMContentLoaded", init);
})();
