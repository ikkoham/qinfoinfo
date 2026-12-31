(function () {
  'use strict';

  var JAPAN_DEFAULT_CENTER = [35.6, 137.4];
  var JAPAN_DEFAULT_ZOOM = 5;
  var JAPAN_BOUNDS = [
    [25.5, 126.8],
    [44.2, 144.8]
  ];
  var TILE_URLS = {
    pale: 'https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png',
    std: 'https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png'
  };
  var TILE_ATTRIBUTION =
    '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener noreferrer">地理院タイル（国土地理院）</a>';

  function normalizeText(str) {
    return (str || '').normalize('NFKC').toLowerCase().trim();
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isSafeHttpUrl(url) {
    return /^https?:\/\//i.test((url || '').trim());
  }

  function parseHeadingAndPi(rawHeading, nonPiParens) {
    var trimmed = (rawHeading || '').trim();
    var match = trimmed.match(/^(.*?)\s*[（(]([^()（）]+)[）)]\s*$/);
    if (!match) {
      return { title: trimmed, pi: '' };
    }
    var candidate = match[2].trim();
    if (Array.isArray(nonPiParens) && nonPiParens.indexOf(candidate) !== -1) {
      return { title: trimmed, pi: '' };
    }
    return {
      title: match[1].trim() || trimmed,
      pi: candidate
    };
  }

  function splitResearchTopics(rawFields) {
    if (!rawFields) return [];
    var parts = [];
    var current = '';
    var depth = 0;
    for (var i = 0; i < rawFields.length; i++) {
      var ch = rawFields[i];
      if (ch === '(' || ch === '（') {
        depth++;
        current += ch;
      } else if (ch === ')' || ch === '）') {
        if (depth > 0) depth--;
        current += ch;
      } else if (depth === 0 && (ch === '・' || ch === '、' || ch === '，' || ch === ',')) {
        var token = current.trim();
        if (token) parts.push(token);
        current = '';
      } else {
        current += ch;
      }
    }
    var tail = current.trim();
    if (tail) parts.push(tail);
    return parts;
  }

  function buildPrefectureToRegionMap(regions) {
    var map = {};
    (regions || []).forEach(function (region) {
      (region.prefectures || []).forEach(function (pref) {
        map[pref] = { id: region.id, label: region.label };
      });
    });
    return map;
  }

  function matchFieldCategories(fieldsText, fieldCategories) {
    var norm = normalizeText(fieldsText);
    var matched = [];
    (fieldCategories || []).forEach(function (cat) {
      var hit = (cat.keywords || []).some(function (kw) {
        return norm.indexOf(normalizeText(kw)) !== -1;
      });
      if (hit) matched.push(cat.id);
    });
    return matched;
  }

  function resolveLocation(sectionTitle, rawHeading, config, prefToRegion) {
    var category = 'university';
    if (sectionTitle === '研究機関・センター') {
      category = 'institute';
    } else if (sectionTitle === '企業研究機関') {
      category = 'corporate';
    }

    var organization = sectionTitle;
    var loc = null;
    var nonPiParens = [];

    if (category === 'university') {
      var baseInst = (config.institutions || {})[sectionTitle];
      if (baseInst) {
        loc = {
          prefecture: baseInst.prefecture,
          campus: baseInst.campus,
          lat: baseInst.lat,
          lng: baseInst.lng
        };
      }
      var overrides = config.campusOverrides || [];
      for (var i = 0; i < overrides.length; i++) {
        var ov = overrides[i];
        if (ov.institution !== sectionTitle) continue;
        var matchedOv = (ov.match || []).some(function (kw) {
          return rawHeading.indexOf(kw) !== -1;
        });
        if (matchedOv) {
          loc = {
            prefecture: ov.prefecture,
            campus: ov.campus,
            lat: ov.lat,
            lng: ov.lng
          };
          break;
        }
      }
    } else {
      var named = config.namedEntries || [];
      for (var j = 0; j < named.length; j++) {
        var entry = named[j];
        var matchedNamed = (entry.match || []).some(function (kw) {
          return rawHeading.indexOf(kw) !== -1;
        });
        if (matchedNamed) {
          organization = entry.organization || sectionTitle;
          nonPiParens = entry.nonPiParens || [];
          loc = {
            prefecture: entry.prefecture,
            campus: entry.campus,
            lat: entry.lat,
            lng: entry.lng
          };
          break;
        }
      }
    }

    var region = loc && loc.prefecture && prefToRegion[loc.prefecture]
      ? prefToRegion[loc.prefecture]
      : { id: '', label: '' };

    var campusKey = loc
      ? [loc.prefecture, loc.campus, loc.lat.toFixed(4), loc.lng.toFixed(4)].join('|')
      : '';

    return {
      category: category,
      organization: organization,
      prefecture: loc ? loc.prefecture : '',
      campus: loc ? loc.campus : '',
      regionId: region.id,
      regionLabel: region.label,
      lat: loc ? loc.lat : null,
      lng: loc ? loc.lng : null,
      campusKey: campusKey,
      nonPiParens: nonPiParens
    };
  }

  function parseLabsFromSource(sourceEl, config) {
    var prefToRegion = buildPrefectureToRegionMap(config.regions);
    var introNodes = [];
    var labs = [];
    var currentSection = '';
    var currentLab = null;
    var seenFirstH2 = false;

    function finalizeLab() {
      if (!currentLab) return;
      labs.push(currentLab);
      currentLab = null;
    }

    var children = Array.prototype.slice.call(sourceEl.children);
    children.forEach(function (el) {
      var tag = el.tagName;
      if (tag === 'H2') {
        seenFirstH2 = true;
        finalizeLab();
        currentSection = (el.textContent || '').trim();
        return;
      }

      if (!seenFirstH2) {
        introNodes.push(el.cloneNode(true));
        return;
      }

      if (tag === 'H3') {
        finalizeLab();
        var rawHeading = (el.textContent || '').trim();
        var meta = resolveLocation(currentSection, rawHeading, config, prefToRegion);
        var parsed = parseHeadingAndPi(rawHeading, meta.nonPiParens);

        var displayLabName = parsed.title;
        if (meta.category !== 'university' && displayLabName.indexOf(meta.organization + ' ') === 0) {
          displayLabName = displayLabName.slice(meta.organization.length + 1).trim();
        }

        currentLab = {
          id: 'lab-' + (labs.length + 1),
          section: currentSection,
          category: meta.category,
          organization: meta.organization,
          labName: displayLabName,
          rawHeading: rawHeading,
          pi: parsed.pi,
          fieldsRaw: '',
          topics: [],
          fieldCategoryIds: [],
          url: '',
          prefecture: meta.prefecture,
          campus: meta.campus,
          regionId: meta.regionId,
          regionLabel: meta.regionLabel,
          lat: meta.lat,
          lng: meta.lng,
          campusKey: meta.campusKey,
          searchText: ''
        };
        return;
      }

      if (tag === 'UL' && currentLab) {
        var items = el.querySelectorAll('li');
        Array.prototype.forEach.call(items, function (li) {
          var text = (li.textContent || '').trim();
          var fieldMatch = text.match(/^研究分野\s*[:：]\s*(.+)$/);
          if (fieldMatch) {
            currentLab.fieldsRaw = fieldMatch[1].trim();
            currentLab.topics = splitResearchTopics(currentLab.fieldsRaw);
            currentLab.fieldCategoryIds = matchFieldCategories(
              currentLab.fieldsRaw,
              config.fieldCategories
            );
            return;
          }
          var hpMatch = text.match(/^HP\s*[:：]\s*(.*)$/i);
          if (hpMatch) {
            var anchor = li.querySelector('a[href]');
            var candidateUrl = anchor ? anchor.getAttribute('href') : hpMatch[1].trim();
            if (isSafeHttpUrl(candidateUrl)) {
              currentLab.url = candidateUrl.trim();
            }
          }
        });
      }
    });
    finalizeLab();

    var fieldLabelById = {};
    (config.fieldCategories || []).forEach(function (fc) {
      fieldLabelById[fc.id] = fc.label;
    });

    labs.forEach(function (lab) {
      var fieldLabels = lab.fieldCategoryIds.map(function (id) {
        return fieldLabelById[id] || '';
      });
      lab.searchText = normalizeText(
        [
          lab.section,
          lab.organization,
          lab.labName,
          lab.rawHeading,
          lab.pi,
          lab.fieldsRaw,
          fieldLabels.join(' '),
          lab.prefecture,
          lab.campus,
          lab.regionLabel
        ].join(' ')
      );
    });

    return { introNodes: introNodes, labs: labs };
  }

  function initLabExplorer() {
    var root = document.getElementById('qlab-explorer');
    var sourceEl = document.getElementById('qlab-source');
    var configEl = document.getElementById('qlab-location-data');
    if (!root || !sourceEl || !configEl || typeof window.L === 'undefined') {
      return;
    }

    var config;
    try {
      config = JSON.parse(configEl.textContent || '{}');
    } catch (e) {
      return;
    }

    var parsed = parseLabsFromSource(sourceEl, config);
    var allLabs = parsed.labs;
    if (!allLabs.length) return;

    // Populate lead paragraph and collapsible policy details from original markdown intro
    var leadEl = document.getElementById('qlab-lead');
    var policyBody = document.getElementById('qlab-policy-body');
    if (parsed.introNodes.length) {
      if (leadEl && parsed.introNodes[0]) {
        leadEl.textContent = (parsed.introNodes[0].textContent || '').trim();
      }
      if (policyBody) {
        policyBody.innerHTML = '';
        parsed.introNodes.slice(1).forEach(function (node) {
          policyBody.appendChild(node);
        });
      }
    }

    // Activate enhanced UI and hide raw markdown source by default
    root.hidden = false;
    sourceEl.classList.add('qlab-source-hidden');

    // DOM elements
    var searchInput = document.getElementById('qlab-search');
    var searchClearBtn = document.getElementById('qlab-search-clear');
    var prefSelect = document.getElementById('qlab-prefecture');
    var orgSelect = document.getElementById('qlab-organization');
    var resetBtn = document.getElementById('qlab-reset');
    var fieldChipsEl = document.getElementById('qlab-field-chips');
    var statsEl = document.getElementById('qlab-stats');
    var activeChipsEl = document.getElementById('qlab-active-chips');
    var listEl = document.getElementById('qlab-list');
    var mapEl = document.getElementById('qlab-map');
    var fitJapanBtn = document.getElementById('qlab-fit-japan');
    var tileBtns = root.querySelectorAll('[data-tile-style]');
    var viewModeBtns = root.querySelectorAll('[data-view-mode]');
    var workspaceEl = document.getElementById('qlab-workspace');
    var toolbarEl = document.getElementById('qlab-toolbar');
    var policyEl = document.getElementById('qlab-policy');

    // Category labels lookup (used for organization dropdown optgroups)
    var categoryLabelMap = {
      university: '大学',
      institute: '研究機関・センター',
      corporate: '企業研究機関'
    };
    var fieldLabelMap = {};
    (config.fieldCategories || []).forEach(function (fc) {
      fieldLabelMap[fc.id] = fc.label;
    });

    // Application state
    var state = {
      q: '',
      tags: [],
      pref: '',
      org: '',
      campusKeys: null, // array of campusKeys selected on map, or null
      campusLabel: '',
      tileStyle: 'pale',
      viewMode: 'interactive'
    };

    function toggleFieldTag(fid) {
      if (!fid) {
        state.tags = [];
      } else {
        var idx = state.tags.indexOf(fid);
        if (idx === -1) {
          state.tags = state.tags.concat([fid]);
        } else {
          state.tags = state.tags.filter(function (id) {
            return id !== fid;
          });
        }
      }
      state.campusKeys = null;
      state.campusLabel = '';
      renderAll();
    }

    // Restore initial state from URL query params
    function readStateFromUrl() {
      if (typeof window.URLSearchParams === 'undefined') return;
      var params = new URLSearchParams(window.location.search);
      state.q = params.get('q') || '';
      var tagsParam = params.get('tags') || params.get('field') || '';
      state.tags = tagsParam
        ? tagsParam.split(',').map(function (s) { return s.trim(); }).filter(function (id) { return !!fieldLabelMap[id]; })
        : [];
      state.pref = params.get('pref') || '';
      state.org = params.get('org') || '';
      var campusParam = params.get('campus') || '';
      if (campusParam) {
        state.campusKeys = [campusParam];
        var matchedLab = allLabs.find(function (l) {
          return l.campusKey === campusParam;
        });
        state.campusLabel = matchedLab
          ? matchedLab.prefecture + ' ' + matchedLab.campus
          : '';
      }
    }

    function writeStateToUrl() {
      if (typeof window.URLSearchParams === 'undefined' || !window.history || !window.history.replaceState) {
        return;
      }
      var params = new URLSearchParams();
      if (state.q) params.set('q', state.q);
      if (state.tags.length) params.set('tags', state.tags.join(','));
      if (state.pref) params.set('pref', state.pref);
      if (state.org) params.set('org', state.org);
      if (state.campusKeys && state.campusKeys.length === 1) {
        params.set('campus', state.campusKeys[0]);
      }
      var qs = params.toString();
      var nextUrl = window.location.pathname + (qs ? '?' + qs : '') + window.location.hash;
      window.history.replaceState(null, '', nextUrl);
    }

    // Build static filter dropdown options and field chips
    function populateFilterOptions() {
      // Prefectures grouped by region
      var prefCounts = {};
      allLabs.forEach(function (lab) {
        if (lab.prefecture) {
          prefCounts[lab.prefecture] = (prefCounts[lab.prefecture] || 0) + 1;
        }
      });

      prefSelect.innerHTML = '';
      var allPrefOpt = document.createElement('option');
      allPrefOpt.value = '';
      allPrefOpt.textContent = '都道府県：すべて';
      prefSelect.appendChild(allPrefOpt);

      (config.regions || []).forEach(function (region) {
        var activePrefs = (region.prefectures || []).filter(function (p) {
          return prefCounts[p] > 0;
        });
        if (!activePrefs.length) return;
        var group = document.createElement('optgroup');
        group.label = region.label;
        activePrefs.forEach(function (pref) {
          var opt = document.createElement('option');
          opt.value = pref;
          opt.textContent = pref + '（' + prefCounts[pref] + '件）';
          group.appendChild(opt);
        });
        prefSelect.appendChild(group);
      });

      // Organizations grouped by category
      var orgGroups = { university: [], institute: [], corporate: [] };
      var orgCounts = {};
      allLabs.forEach(function (lab) {
        if (!orgCounts[lab.organization]) {
          orgCounts[lab.organization] = 0;
          if (orgGroups[lab.category]) {
            orgGroups[lab.category].push(lab.organization);
          }
        }
        orgCounts[lab.organization]++;
      });

      orgSelect.innerHTML = '';
      var allOrgOpt = document.createElement('option');
      allOrgOpt.value = '';
      allOrgOpt.textContent = '機関：すべて';
      orgSelect.appendChild(allOrgOpt);

      ['university', 'institute', 'corporate'].forEach(function (catId) {
        var orgs = orgGroups[catId];
        if (!orgs || !orgs.length) return;
        var group = document.createElement('optgroup');
        group.label = categoryLabelMap[catId];
        orgs.forEach(function (orgName) {
          var opt = document.createElement('option');
          opt.value = orgName;
          opt.textContent = orgName + '（' + orgCounts[orgName] + '件）';
          group.appendChild(opt);
        });
        orgSelect.appendChild(group);
      });

      // Field category quick-filter chips
      var fieldCounts = {};
      allLabs.forEach(function (lab) {
        lab.fieldCategoryIds.forEach(function (fid) {
          fieldCounts[fid] = (fieldCounts[fid] || 0) + 1;
        });
      });

      fieldChipsEl.innerHTML = '';
      var allChip = document.createElement('button');
      allChip.type = 'button';
      allChip.className = 'qlab-field-chip';
      allChip.setAttribute('data-field-id', '');
      allChip.textContent = 'すべて';
      fieldChipsEl.appendChild(allChip);

      (config.fieldCategories || []).forEach(function (fc) {
        var count = fieldCounts[fc.id] || 0;
        if (!count) return;
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'qlab-field-chip';
        btn.setAttribute('data-field-id', fc.id);
        btn.innerHTML =
          '<span class="qlab-tag-hash" aria-hidden="true">#</span>' +
          '<span>' + escapeHtml(fc.label) + '</span>' +
          '<span class="qlab-chip-count">(' + count + ')</span>';
        fieldChipsEl.appendChild(btn);
      });
    }

    // Initialize Leaflet map
    var map = window.L.map(mapEl, {
      center: JAPAN_DEFAULT_CENTER,
      zoom: JAPAN_DEFAULT_ZOOM,
      minZoom: 3.5,
      maxZoom: 18,
      zoomSnap: 0.25,
      zoomDelta: 0.5,
      zoomControl: false,
      scrollWheelZoom: true
    });

    function fitJapanView(animate) {
      map.fitBounds(JAPAN_BOUNDS, {
        padding: [16, 16],
        maxZoom: 5.5,
        animate: animate !== false
      });
    }

    window.L.control.zoom({ position: 'topright' }).addTo(map);

    var tileLayers = {
      pale: window.L.tileLayer(TILE_URLS.pale, {
        minZoom: 3,
        minNativeZoom: 5,
        maxNativeZoom: 18,
        maxZoom: 18,
        attribution: TILE_ATTRIBUTION
      }),
      std: window.L.tileLayer(TILE_URLS.std, {
        minZoom: 3,
        minNativeZoom: 4,
        maxNativeZoom: 18,
        maxZoom: 18,
        attribution: TILE_ATTRIBUTION
      })
    };
    tileLayers.pale.addTo(map);

    var markerLayer = window.L.layerGroup().addTo(map);

    // Filtering logic
    function getBaseFilteredLabs() {
      var tokens = normalizeText(state.q).split(/\s+/).filter(Boolean);
      return allLabs.filter(function (lab) {
        if (state.tags.length) {
          for (var t = 0; t < state.tags.length; t++) {
            if (lab.fieldCategoryIds.indexOf(state.tags[t]) === -1) return false;
          }
        }
        if (state.pref && lab.prefecture !== state.pref) return false;
        if (state.org && lab.organization !== state.org) return false;
        if (tokens.length) {
          for (var i = 0; i < tokens.length; i++) {
            if (lab.searchText.indexOf(tokens[i]) === -1) return false;
          }
        }
        return true;
      });
    }

    function getVisibleLabs(baseLabs) {
      if (!state.campusKeys || !state.campusKeys.length) {
        return baseLabs;
      }
      return baseLabs.filter(function (lab) {
        return state.campusKeys.indexOf(lab.campusKey) !== -1;
      });
    }

    // Group mapped labs by campusKey, then cluster in screen space
    function buildCampuses(labs) {
      var byKey = {};
      var list = [];
      labs.forEach(function (lab) {
        if (lab.lat === null || lab.lng === null || !lab.campusKey) return;
        if (!byKey[lab.campusKey]) {
          byKey[lab.campusKey] = {
            campusKey: lab.campusKey,
            prefecture: lab.prefecture,
            campus: lab.campus,
            lat: lab.lat,
            lng: lab.lng,
            orgs: {},
            labs: []
          };
          list.push(byKey[lab.campusKey]);
        }
        byKey[lab.campusKey].labs.push(lab);
        byKey[lab.campusKey].orgs[lab.organization] = true;
      });
      return list;
    }

    function clusterCampuses(campuses) {
      var zoom = map.getZoom();
      var radiusPx = zoom >= 14 ? 0 : zoom >= 11 ? 28 : 40;
      var projected = campuses.map(function (c) {
        return {
          campus: c,
          pt: map.latLngToContainerPoint([c.lat, c.lng])
        };
      });
      // Sort descending by lab count so major hubs anchor clusters stably
      projected.sort(function (a, b) {
        return b.campus.labs.length - a.campus.labs.length;
      });

      var clusters = [];
      projected.forEach(function (item) {
        var assigned = null;
        if (radiusPx > 0) {
          for (var i = 0; i < clusters.length; i++) {
            var cl = clusters[i];
            var dx = item.pt.x - cl.pt.x;
            var dy = item.pt.y - cl.pt.y;
            if (dx * dx + dy * dy <= radiusPx * radiusPx) {
              assigned = cl;
              break;
            }
          }
        }
        if (assigned) {
          var prevWeight = assigned.labCount;
          var addWeight = item.campus.labs.length;
          var totalWeight = prevWeight + addWeight;
          assigned.lat = (assigned.lat * prevWeight + item.campus.lat * addWeight) / totalWeight;
          assigned.lng = (assigned.lng * prevWeight + item.campus.lng * addWeight) / totalWeight;
          assigned.pt = map.latLngToContainerPoint([assigned.lat, assigned.lng]);
          assigned.campuses.push(item.campus);
          assigned.labCount = totalWeight;
        } else {
          clusters.push({
            lat: item.campus.lat,
            lng: item.campus.lng,
            pt: item.pt,
            campuses: [item.campus],
            labCount: item.campus.labs.length
          });
        }
      });

      return clusters;
    }

    function formatClusterLabel(cluster) {
      if (cluster.campuses.length === 1) {
        var c = cluster.campuses[0];
        var orgNames = Object.keys(c.orgs);
        var orgPrefix = orgNames.length === 1 ? orgNames[0] + ' ' : '';
        return orgPrefix + c.campus;
      }
      var prefs = [];
      cluster.campuses.forEach(function (c) {
        if (prefs.indexOf(c.prefecture) === -1) prefs.push(c.prefecture);
      });
      if (prefs.length === 1) {
        return prefs[0] + '（' + cluster.campuses.length + '拠点）';
      }
      if (prefs.length <= 2) {
        return prefs.join('・') + ' 周辺（' + cluster.campuses.length + '拠点）';
      }
      return prefs.slice(0, 2).join('・') + 'ほか 周辺（' + cluster.campuses.length + '拠点）';
    }

    function isClusterSelected(cluster) {
      if (!state.campusKeys || !state.campusKeys.length) return false;
      return cluster.campuses.some(function (c) {
        return state.campusKeys.indexOf(c.campusKey) !== -1;
      });
    }

    function renderMarkers(baseLabs) {
      markerLayer.clearLayers();
      var campuses = buildCampuses(baseLabs);
      var clusters = clusterCampuses(campuses);

      clusters.forEach(function (cluster) {
        var count = cluster.labCount;
        var selected = isClusterSelected(cluster);
        var size = count >= 30 ? 44 : count >= 10 ? 38 : count >= 4 ? 33 : 28;
        var sizeClass = count >= 30 ? 'is-xl' : count >= 10 ? 'is-lg' : count >= 4 ? 'is-md' : 'is-sm';
        var label = formatClusterLabel(cluster);

        var icon = window.L.divIcon({
          className: 'qlab-marker-wrap',
          html:
            '<button type="button" class="qlab-marker ' +
            sizeClass +
            (selected ? ' is-selected' : '') +
            '" aria-label="' +
            escapeHtml(label + ' ' + count + '件') +
            '">' +
            count +
            '</button>',
          iconSize: [size, size],
          iconAnchor: [size / 2, size / 2]
        });

        var marker = window.L.marker([cluster.lat, cluster.lng], {
          icon: icon,
          zIndexOffset: selected ? 500 : count
        });

        marker.bindTooltip(
          '<div class="qlab-tooltip-title">' +
            escapeHtml(label) +
            '</div><div class="qlab-tooltip-sub">' +
            count +
            '件の研究室</div>',
          { direction: 'top', offset: [0, -(size / 2 + 4)], className: 'qlab-tooltip' }
        );

        marker.on('click', function () {
          var keys = cluster.campuses.map(function (c) {
            return c.campusKey;
          });
          var isSameSelection =
            state.campusKeys &&
            state.campusKeys.length === keys.length &&
            keys.every(function (k) {
              return state.campusKeys.indexOf(k) !== -1;
            });

          if (cluster.campuses.length > 1 && map.getZoom() < 12) {
            var bounds = window.L.latLngBounds(
              cluster.campuses.map(function (c) {
                return [c.lat, c.lng];
              })
            );
            state.campusKeys = keys;
            state.campusLabel = label;
            map.fitBounds(bounds, { padding: [48, 48], maxZoom: 13 });
            renderAll({ skipFit: true });
          } else if (isSameSelection) {
            state.campusKeys = null;
            state.campusLabel = '';
            renderAll({ skipFit: true });
          } else {
            state.campusKeys = keys;
            state.campusLabel = label;
            if (cluster.campuses.length === 1 && map.getZoom() < 11) {
              map.setView([cluster.lat, cluster.lng], 12, { animate: true });
            }
            renderAll({ skipFit: true });
          }
        });

        marker.addTo(markerLayer);
      });
    }

    function fitMapToLabs(labs, isDefaultView) {
      var mapped = labs.filter(function (l) {
        return l.lat !== null && l.lng !== null;
      });
      if (!mapped.length || isDefaultView) {
        fitJapanView(true);
        return;
      }
      var uniqueCoords = [];
      var seen = {};
      mapped.forEach(function (l) {
        var k = l.lat.toFixed(4) + ',' + l.lng.toFixed(4);
        if (!seen[k]) {
          seen[k] = true;
          uniqueCoords.push([l.lat, l.lng]);
        }
      });
      if (uniqueCoords.length === 1) {
        map.setView(uniqueCoords[0], 13, { animate: true });
      } else {
        var bounds = window.L.latLngBounds(uniqueCoords);
        map.fitBounds(bounds, { padding: [40, 40], maxZoom: 13 });
      }
    }

    function renderActiveChips() {
      activeChipsEl.innerHTML = '';
      var chips = [];

      if (state.campusKeys && state.campusKeys.length) {
        chips.push({
          label: '拠点: ' + (state.campusLabel || '選択中のエリア'),
          onRemove: function () {
            state.campusKeys = null;
            state.campusLabel = '';
            renderAll({ skipFit: true });
          }
        });
      }
      state.tags.forEach(function (fid) {
        if (!fieldLabelMap[fid]) return;
        chips.push({
          label: '#' + fieldLabelMap[fid],
          onRemove: function () {
            toggleFieldTag(fid);
          }
        });
      });
      if (state.pref) {
        chips.push({
          label: '地域: ' + state.pref,
          onRemove: function () {
            state.pref = '';
            renderAll();
          }
        });
      }
      if (state.org) {
        chips.push({
          label: '機関: ' + state.org,
          onRemove: function () {
            state.org = '';
            renderAll();
          }
        });
      }

      activeChipsEl.hidden = chips.length === 0;
      chips.forEach(function (chip) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'qlab-active-chip';
        btn.innerHTML =
          '<span>' + escapeHtml(chip.label) + '</span>' +
          '<span class="qlab-active-chip-x" aria-hidden="true">×</span>';
        btn.setAttribute('aria-label', chip.label + ' を解除');
        btn.addEventListener('click', chip.onRemove);
        activeChipsEl.appendChild(btn);
      });
    }

    function renderLabList(visibleLabs) {
      var orgSet = {};
      visibleLabs.forEach(function (l) {
        orgSet[l.organization] = true;
      });
      var orgCount = Object.keys(orgSet).length;
      statsEl.innerHTML =
        '<strong>' + orgCount + '</strong>機関・<strong>' + visibleLabs.length + '</strong>研究室';

      listEl.innerHTML = '';

      if (!visibleLabs.length) {
        var empty = document.createElement('div');
        empty.className = 'qlab-empty';
        empty.innerHTML =
          '<p class="qlab-empty-title">条件に一致する研究室が見つかりませんでした</p>' +
          '<p class="qlab-empty-desc">検索キーワードや地域・研究分野の条件を変更してお試しください。</p>' +
          '<button type="button" class="qlab-btn-secondary" id="qlab-empty-reset">条件をすべてリセット</button>';
        listEl.appendChild(empty);
        var emptyReset = empty.querySelector('#qlab-empty-reset');
        if (emptyReset) {
          emptyReset.addEventListener('click', resetAllFilters);
        }
        return;
      }

      // Group visible labs by original Markdown section (North to South / Institutes / Corporate)
      var groups = [];
      var groupMap = {};
      visibleLabs.forEach(function (lab) {
        if (!groupMap[lab.section]) {
          groupMap[lab.section] = { section: lab.section, labs: [] };
          groups.push(groupMap[lab.section]);
        }
        groupMap[lab.section].labs.push(lab);
      });

      var frag = document.createDocumentFragment();
      groups.forEach(function (group) {
        var groupEl = document.createElement('div');
        groupEl.className = 'qlab-group';

        var headingEl = document.createElement('div');
        headingEl.className = 'qlab-group-heading';
        headingEl.innerHTML =
          '<span>' + escapeHtml(group.section) + '</span>' +
          '<span class="qlab-group-count">' + group.labs.length + '件</span>';
        groupEl.appendChild(headingEl);

        group.labs.forEach(function (lab) {
          var card = document.createElement('div');
          card.setAttribute('role', 'listitem');
          card.className = 'qlab-card';
          if (state.campusKeys && state.campusKeys.indexOf(lab.campusKey) !== -1) {
            card.classList.add('is-highlighted');
          }

          // Title line: mirrors original "研究室名 (PI名)" with docdock link blue
          var titleWrap = document.createElement('div');
          titleWrap.className = 'qlab-card-title';
          var displayTitle =
            lab.category === 'university'
              ? lab.labName
              : lab.rawHeading.replace(/\s*[（(][^()（）]+[）)]\s*$/, '').trim() || lab.rawHeading;

          if (lab.url) {
            var link = document.createElement('a');
            link.href = lab.url;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.className = 'qlab-card-link';
            link.textContent = displayTitle;
            var extIcon = document.createElement('i');
            extIcon.className = 'fa fa-external-link qlab-ext-icon';
            extIcon.setAttribute('aria-hidden', 'true');
            link.appendChild(extIcon);
            titleWrap.appendChild(link);
          } else {
            var span = document.createElement('span');
            span.textContent = displayTitle;
            titleWrap.appendChild(span);
          }

          if (lab.pi) {
            var piSpan = document.createElement('span');
            piSpan.className = 'qlab-card-pi-inline';
            piSpan.textContent = '(' + lab.pi + ')';
            titleWrap.appendChild(piSpan);
          }

          if (!lab.url) {
            var tba = document.createElement('span');
            tba.className = 'qlab-tba-badge';
            tba.textContent = 'HP: TBA';
            titleWrap.appendChild(tba);
          }
          card.appendChild(titleWrap);

          // Research fields line: mirrors "- 研究分野: ..." with clickable inline topics
          if (lab.topics.length) {
            var fieldsEl = document.createElement('p');
            fieldsEl.className = 'qlab-card-meta';
            var labelSpan = document.createElement('span');
            labelSpan.className = 'qlab-meta-label';
            labelSpan.textContent = '研究分野: ';
            fieldsEl.appendChild(labelSpan);

            lab.topics.forEach(function (topic, idx) {
              if (idx > 0) {
                var sep = document.createElement('span');
                sep.className = 'qlab-topic-sep';
                sep.textContent = '・';
                fieldsEl.appendChild(sep);
              }
              var topicBtn = document.createElement('button');
              topicBtn.type = 'button';
              topicBtn.className = 'qlab-topic-inline';
              topicBtn.textContent = topic;
              topicBtn.title = '「' + topic + '」で検索';
              topicBtn.addEventListener('click', function () {
                state.q = topic;
                state.campusKeys = null;
                state.campusLabel = '';
                searchInput.value = topic;
                renderAll();
              });
              fieldsEl.appendChild(topicBtn);
            });
            card.appendChild(fieldsEl);
          }

          // Clickable field category tags
          if (lab.fieldCategoryIds.length) {
            var tagsWrap = document.createElement('div');
            tagsWrap.className = 'qlab-card-tags';
            lab.fieldCategoryIds.forEach(function (fid) {
              if (!fieldLabelMap[fid]) return;
              var tagBtn = document.createElement('button');
              tagBtn.type = 'button';
              var isSelected = state.tags.indexOf(fid) !== -1;
              tagBtn.className = 'qlab-card-tag' + (isSelected ? ' is-active' : '');
              tagBtn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
              tagBtn.textContent = '#' + fieldLabelMap[fid];
              tagBtn.title = isSelected
                ? '「' + fieldLabelMap[fid] + '」タグの絞り込みを解除'
                : '「' + fieldLabelMap[fid] + '」タグで絞り込み';
              tagBtn.addEventListener('click', function () {
                toggleFieldTag(fid);
              });
              tagsWrap.appendChild(tagBtn);
            });
            card.appendChild(tagsWrap);
          }

          // Footer row: understated map location button
          var footerRow = document.createElement('div');
          footerRow.className = 'qlab-card-footer';

          if (lab.lat !== null && lab.lng !== null) {
            var locBtn = document.createElement('button');
            locBtn.type = 'button';
            locBtn.className = 'qlab-loc-btn';
            locBtn.innerHTML =
              '<i class="fa fa-map-marker" aria-hidden="true"></i> ' +
              '<span>' + escapeHtml(lab.prefecture + ' ' + lab.campus) + '</span>';
            locBtn.title = '地図でこの拠点にフォーカス';
            locBtn.addEventListener('click', function () {
              state.campusKeys = [lab.campusKey];
              state.campusLabel = lab.organization + ' ' + lab.campus;
              map.setView([lab.lat, lab.lng], 13, { animate: true });
              renderAll({ skipFit: true });
              if (window.innerWidth < 992) {
                mapEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
              }
            });
            footerRow.appendChild(locBtn);
          } else {
            var unmapped = document.createElement('span');
            unmapped.className = 'qlab-unmapped';
            unmapped.textContent = '位置情報未登録';
            footerRow.appendChild(unmapped);
          }

          card.appendChild(footerRow);
          groupEl.appendChild(card);
        });

        frag.appendChild(groupEl);
      });

      listEl.appendChild(frag);
    }

    function syncControlUi() {
      if (searchInput.value !== state.q) searchInput.value = state.q;
      searchClearBtn.hidden = !state.q;
      prefSelect.value = state.pref;
      orgSelect.value = state.org;

      var chips = fieldChipsEl.querySelectorAll('.qlab-field-chip');
      Array.prototype.forEach.call(chips, function (chip) {
        var fid = chip.getAttribute('data-field-id') || '';
        var isActive = fid ? state.tags.indexOf(fid) !== -1 : state.tags.length === 0;
        chip.classList.toggle('is-active', isActive);
        chip.setAttribute('aria-pressed', isActive ? 'true' : 'false');
      });

      var hasActiveFilter = !!(
        state.q ||
        state.tags.length ||
        state.pref ||
        state.org ||
        (state.campusKeys && state.campusKeys.length)
      );
      resetBtn.disabled = !hasActiveFilter;
    }

    var lastBaseLabs = allLabs;

    function renderAll(options) {
      var opts = options || {};
      syncControlUi();
      var baseLabs = getBaseFilteredLabs();
      lastBaseLabs = baseLabs;

      // Clear stale campus selection if none of its labs remain in baseLabs
      if (state.campusKeys && state.campusKeys.length) {
        var stillPresent = baseLabs.some(function (lab) {
          return state.campusKeys.indexOf(lab.campusKey) !== -1;
        });
        if (!stillPresent) {
          state.campusKeys = null;
          state.campusLabel = '';
        }
      }

      var visibleLabs = getVisibleLabs(baseLabs);
      renderActiveChips();
      renderLabList(visibleLabs);
      renderMarkers(baseLabs);
      writeStateToUrl();

      if (!opts.skipFit) {
        var isDefault =
          !state.q && !state.tags.length && !state.pref && !state.org && !state.campusKeys;
        fitMapToLabs(visibleLabs, isDefault);
      }
    }

    function resetAllFilters() {
      state.q = '';
      state.tags = [];
      state.pref = '';
      state.org = '';
      state.campusKeys = null;
      state.campusLabel = '';
      renderAll();
    }

    // Event bindings
    var debounceTimer = null;
    searchInput.addEventListener('input', function () {
      var val = searchInput.value;
      searchClearBtn.hidden = !val;
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(function () {
        state.q = val.trim();
        state.campusKeys = null;
        state.campusLabel = '';
        renderAll();
      }, 180);
    });

    searchClearBtn.addEventListener('click', function () {
      state.q = '';
      searchInput.value = '';
      searchInput.focus();
      renderAll();
    });

    prefSelect.addEventListener('change', function () {
      state.pref = prefSelect.value;
      state.campusKeys = null;
      state.campusLabel = '';
      renderAll();
    });

    orgSelect.addEventListener('change', function () {
      state.org = orgSelect.value;
      state.campusKeys = null;
      state.campusLabel = '';
      renderAll();
    });

    resetBtn.addEventListener('click', resetAllFilters);

    fieldChipsEl.addEventListener('click', function (e) {
      var btn = e.target.closest('.qlab-field-chip');
      if (!btn) return;
      var fid = btn.getAttribute('data-field-id') || '';
      toggleFieldTag(fid);
    });

    fitJapanBtn.addEventListener('click', function () {
      state.campusKeys = null;
      state.campusLabel = '';
      fitJapanView(true);
      renderAll({ skipFit: true });
    });

    Array.prototype.forEach.call(tileBtns, function (btn) {
      btn.addEventListener('click', function () {
        var style = btn.getAttribute('data-tile-style');
        if (!style || style === state.tileStyle || !tileLayers[style]) return;
        map.removeLayer(tileLayers[state.tileStyle]);
        tileLayers[style].addTo(map);
        state.tileStyle = style;
        Array.prototype.forEach.call(tileBtns, function (b) {
          var active = b.getAttribute('data-tile-style') === style;
          b.classList.toggle('is-active', active);
          b.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
      });
    });

    Array.prototype.forEach.call(viewModeBtns, function (btn) {
      btn.addEventListener('click', function () {
        var mode = btn.getAttribute('data-view-mode');
        if (!mode || mode === state.viewMode) return;
        state.viewMode = mode;
        var isInteractive = mode === 'interactive';
        workspaceEl.hidden = !isInteractive;
        toolbarEl.hidden = !isInteractive;
        if (leadEl) leadEl.hidden = !isInteractive;
        if (policyEl) policyEl.hidden = !isInteractive;
        sourceEl.classList.toggle('qlab-source-hidden', isInteractive);
        Array.prototype.forEach.call(viewModeBtns, function (b) {
          var active = b.getAttribute('data-view-mode') === mode;
          b.classList.toggle('is-active', active);
          b.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
        if (isInteractive) {
          setTimeout(function () {
            map.invalidateSize();
            renderMarkers(lastBaseLabs);
          }, 50);
        }
      });
    });

    // Re-cluster smoothly on zoom/resize
    map.on('zoomend', function () {
      renderMarkers(lastBaseLabs);
    });

    var resizeTimer = null;
    window.addEventListener('resize', function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        if (state.viewMode === 'interactive') {
          map.invalidateSize();
          renderMarkers(lastBaseLabs);
        }
      }, 150);
    });

    // Boot
    populateFilterOptions();
    readStateFromUrl();
    var hasInitialFilter = !!(
      state.q || state.tags.length || state.pref || state.org || state.campusKeys
    );
    if (!hasInitialFilter) {
      fitJapanView(false);
    }
    renderAll({ skipFit: !hasInitialFilter });
    setTimeout(function () {
      map.invalidateSize();
      if (!hasInitialFilter) {
        fitJapanView(false);
      }
      renderMarkers(lastBaseLabs);
    }, 100);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initLabExplorer);
  } else {
    initLabExplorer();
  }
})();
