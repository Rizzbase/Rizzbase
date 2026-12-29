// @ts-nocheck
// Glass homepage behaviour, formerly a string run through new Function.
// That broke under the production CSP (no unsafe-eval): the effect threw,
// React unmounted the root, and the homepage went blank beige. Keep this
// as a real bundled function so CSP stays strict.
export function runGlassScript(__glassOn) {

  var snippets = {
    node: {
      install: "npm install rizzbase",
      code: '<span class="kw">import</span> { Rizzbase } <span class="kw">from</span> <span class="st">"rizzbase"</span>;\n\n<span class="kw">const</span> db = <span class="kw">new</span> <span class="fn">Rizzbase</span>(<span class="st">"./my-project.rizz"</span>, getPassphrasePrivately());\n\n<span class="cm">// First run only. Later runs use await db.open().</span>\n<span class="kw">await</span> db.<span class="fn">create</span>(<span class="st">"My project"</span>);\n\n<span class="kw">const</span> collection = <span class="kw">await</span> db.<span class="fn">createCollection</span>(<span class="st">"general"</span>);\n<span class="kw">await</span> db.<span class="fn">createDocument</span>(collection.id, <span class="st">"welcome"</span>, { message: <span class="st">"hello"</span> });\n<span class="kw">const</span> welcome = <span class="kw">await</span> db.<span class="fn">getDocument</span>(collection.id, <span class="st">"welcome"</span>);'
    },
    python: {
      install: "python -m pip install rizzbase",
      code: '<span class="kw">from</span> getpass <span class="kw">import</span> getpass\n<span class="kw">from</span> rizzbase <span class="kw">import</span> Rizzbase\n\ndb = <span class="fn">Rizzbase</span>(<span class="st">"./my-project.rizz"</span>, <span class="fn">getpass</span>(<span class="st">"Project passphrase: "</span>))\n\n<span class="cm"># First run only. Later runs use db.open().</span>\ndb.<span class="fn">create</span>(<span class="st">"My project"</span>)\n\ncollection = db.<span class="fn">create_collection</span>(<span class="st">"general"</span>)\ndb.<span class="fn">create_document</span>(collection[<span class="st">"id"</span>], <span class="st">"welcome"</span>, {<span class="st">"message"</span>: <span class="st">"hello"</span>})\nwelcome = db.<span class="fn">get_document</span>(collection[<span class="st">"id"</span>], <span class="st">"welcome"</span>)'
    },
    go: {
      install: "go get github.com/pazti/Rizz-Base/sdk/go",
      code: '<span class="kw">import</span> rizzbase <span class="st">"github.com/pazti/Rizz-Base/sdk/go"</span>\n\ndb, err := rizzbase.<span class="fn">New</span>(<span class="st">"./journal.rizz"</span>, readPassphrasePrivately())\n<span class="kw">if</span> err != <span class="kw">nil</span> { log.<span class="fn">Fatal</span>(err) }\n\n<span class="cm">// Open an existing project, or Create on first run.</span>\n<span class="kw">if</span> _, err := db.<span class="fn">Open</span>(ctx); err != <span class="kw">nil</span> {\n  <span class="kw">if</span> _, err := db.<span class="fn">Create</span>(ctx, <span class="st">"Personal journal"</span>); err != <span class="kw">nil</span> {\n    log.<span class="fn">Fatal</span>(err)\n  }\n}\n\ncollection, err := db.<span class="fn">CreateCollection</span>(ctx, <span class="st">"notes"</span>)\n_, err = db.<span class="fn">CreateDocument</span>(ctx, collection.ID, <span class="st">"hello"</span>, map[string]any{<span class="st">"title"</span>: <span class="st">"Hello, local storage"</span>})'
    }
  };
  var codeBox = document.getElementById("codeBox");
  var installCmd = document.getElementById("installCmd");
  var copyBtn = document.getElementById("copyBtn");
  function setTab(name){
    codeBox.innerHTML = snippets[name].code;
    installCmd.textContent = snippets[name].install;
    resetCopy();
    var btns = document.querySelectorAll(".tabs button");
    for (var i = 0; i < btns.length; i++){
      btns[i].setAttribute("aria-selected", btns[i].getAttribute("data-tab") === name ? "true" : "false");
    }
  }
  var tabBtns = document.querySelectorAll(".tabs button");
  for (var i = 0; i < tabBtns.length; i++){
    tabBtns[i].addEventListener("click", function(){ setTab(this.getAttribute("data-tab")); });
  }
  setTab("node");
  var copyLabel = document.getElementById("copyLabel");
  function resetCopy(){
    copyBtn.classList.remove("done");
    if (copyLabel) copyLabel.textContent = "Copy";
  }
  function copyText(text, done){
    if (navigator.clipboard && navigator.clipboard.writeText){
      navigator.clipboard.writeText(text).then(done, done);
    } else {
      var ta = document.createElement("textarea");
      ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta); ta.select();
      try { document.execCommand("copy"); } catch(e){}
      document.body.removeChild(ta); done();
    }
  }
  copyBtn.addEventListener("click", function(){
    copyText(installCmd.textContent, function(){
      copyBtn.classList.add("done");
      if (copyLabel) copyLabel.textContent = "Copied";
      setTimeout(resetCopy, 1800);
    });
  });

  var cd = document.getElementById("countdown");
  if (cd){
    var target = new Date("2027-01-01T00:00:00+01:00").getTime();
    var days = Math.ceil((target - Date.now()) / 86400000);
    if (days > 1){ cd.textContent = "Launches in " + days + " days · 1 January 2027"; }
    else if (days === 1){ cd.textContent = "Launches tomorrow · 1 January 2027"; }
    else if (days === 0){ cd.textContent = "Launching today · 1 January 2027"; }
    else { cd.textContent = "Mini cloud is live"; }
  }

  /* ---------- page router ---------- */
  var pageNames = ["home", "studio", "docs", "compare", "pricing", "privacy"];
  var docNames = ["overview", "installation", "studio", "cli", "go-sdk", "node-sdk", "python-sdk", "events", "format-v1", "format-v2", "project-scaling", "benchmarks", "sdks", "security"];
  var navShell = document.getElementById("navShell");
  var navToggle = document.getElementById("navToggle");

  function showDoc(slug){
    if (docNames.indexOf(slug) < 0) slug = "overview";
    var docs = document.querySelectorAll(".doc");
    for (var i = 0; i < docs.length; i++){
      docs[i].classList.toggle("active", docs[i].getAttribute("data-doc") === slug);
    }
    var links = document.querySelectorAll("[data-doclink]");
    for (var j = 0; j < links.length; j++){
      links[j].classList.toggle("active", links[j].getAttribute("data-doclink") === slug);
    }
    onDocShown(slug);
  }

  var currentPage = "home";

  function syncHash(page, sub){
    /* Keep the fragment in sync for deep links where the host allows it.
       replaceState fires no event and reloads nothing; in locked down
       embedded viewers it can throw, and navigation must not depend on it. */
    try {
      if (window.history && history.replaceState){
        history.replaceState(null, "", "/" + page + (sub ? "/" + sub : ""));
      }
    } catch (e) {}
  }

  function showRoute(page, sub, anchor){
    if (pageNames.indexOf(page) < 0) return;
    currentPage = page;
    var pages = document.querySelectorAll(".page");
    for (var i = 0; i < pages.length; i++){
      pages[i].classList.toggle("active", pages[i].getAttribute("data-page") === page);
    }
    var routeLinks = document.querySelectorAll("[data-route]");
    for (var k = 0; k < routeLinks.length; k++){
      var isCur = routeLinks[k].getAttribute("data-route") === page;
      routeLinks[k].classList.toggle("active", isCur);
      if (isCur) routeLinks[k].setAttribute("aria-current", "page");
      else routeLinks[k].removeAttribute("aria-current");
    }
    if (page === "docs") showDoc(sub || "overview");
    if (navShell) navShell.classList.remove("open");
    if (navToggle) navToggle.setAttribute("aria-expanded", "false");
    if (!anchor) syncHash(page, sub);
    if (anchor){
      var el = document.getElementById(anchor);
      if (el){ onRouteShown(page); el.scrollIntoView(); return; }
    }
    window.scrollTo(0, 0);
    onRouteShown(page);
  }

  function render(){
    var hash = "";
    try { hash = location.pathname || ""; } catch (e) { hash = ""; }
    if (hash.indexOf("/") === 0){
      var parts = hash.slice(1).split("/");
      if (pageNames.indexOf(parts[0]) < 0) return;
      showRoute(parts[0] || "home", parts[1] || "");
    } else if (hash.length > 1){
      showRoute("home", "", hash.slice(1));
    } else {
      showRoute(currentPage || "home", "");
    }
  }
  __glassOn(window,"popstate", render);

  /* Page links switch on the tap itself. Relying on the fragment change
     alone left the other pages unreachable in embedded viewers where the
     fragment never reaches the page, so every in page link is handled
     here directly and the native jump is cancelled. */
  __glassOn(document,"click", function(ev){
    var node = ev.target;
    while (node && node !== document && node.tagName !== "A"){ node = node.parentNode; }
    if (!node || node.tagName !== "A") return;
    if (node.classList && node.classList.contains("skip-link")){
      ev.preventDefault();
      if (currentPage !== "home") showRoute("home", "");
      window.scrollTo(0, 0);
      var mainEl = document.getElementById("top");
      if (mainEl && mainEl.focus) mainEl.focus({ preventScroll: true });
      return;
    }
    var href = node.getAttribute("href") || "";
    if (href.indexOf("#/") === 0 || href.charAt(0) === "/"){
      var parts = href.replace(/^#/, "").slice(1).split("/");
      if (pageNames.indexOf(parts[0]) < 0) return;
      ev.preventDefault();
      showRoute(parts[0] || "home", parts[1] || "");
    } else if (href.charAt(0) === "#" && href.length > 1){
      ev.preventDefault();
      var anchor = href.slice(1);
      if (currentPage !== "home"){ showRoute("home", ""); }
      var el = document.getElementById(anchor);
      if (el){ el.scrollIntoView(); }
    }
  });

  if (navToggle){
    navToggle.addEventListener("click", function(){
      var open = navShell.classList.toggle("open");
      navToggle.setAttribute("aria-expanded", open ? "true" : "false");
    });
  }
  var menuLinks = document.querySelectorAll("#mobileMenu a");
  for (var m = 0; m < menuLinks.length; m++){
    menuLinks[m].addEventListener("click", function(){
      navShell.classList.remove("open");
      if (navToggle) navToggle.setAttribute("aria-expanded", "false");
    });
  }

  /* ---------- studio preview tabs ---------- */
  function wireTabs(btnSel, attr, panelSel, panelAttr){
    var btns = document.querySelectorAll(btnSel);
    for (var i = 0; i < btns.length; i++){
      btns[i].addEventListener("click", function(){
        var val = this.getAttribute(attr);
        for (var a = 0; a < btns.length; a++){
          btns[a].setAttribute("aria-selected", btns[a].getAttribute(attr) === val ? "true" : "false");
        }
        var panels = document.querySelectorAll(panelSel);
        for (var b = 0; b < panels.length; b++){
          panels[b].classList.toggle("active", panels[b].getAttribute(panelAttr) === val);
        }
      });
    }
  }
  wireTabs("[data-sp]", "data-sp", "[data-spview]", "data-spview");
  wireTabs("[data-mode]", "data-mode", "[data-pane]", "data-pane");

  /* ---------- realtime simulation ---------- */
  var simBtn = document.getElementById("simBtn");
  var feedList = document.getElementById("feedList");
  var simEvents = [
    { ev: "yap", html: "<b>funmi</b> posted in launch-day-chaos: “hotfix is out, breathe everyone”" },
    { ev: "join", html: "<b>ibrahim</b> joined ship-it-bestie" },
    { ev: "yap", html: "<b>ada</b> posted in no-bugs-allowed: “all checks green on the new build”" },
    { ev: "rule", html: "<b>owner</b> pinned the welcome yap in hot-girl-deploy" },
    { ev: "yap", html: "<b>temi</b> posted in quiet-launch-club: “one more tester, then we open the doors”" }
  ];
  var simIdx = 0;
  if (simBtn && feedList){
    simBtn.addEventListener("click", function(){
      var e = simEvents[simIdx % simEvents.length];
      simIdx++;
      var li = document.createElement("li");
      var now = new Date();
      var hh = ("0" + now.getHours()).slice(-2);
      var mm = ("0" + now.getMinutes()).slice(-2);
      li.innerHTML = '<span class="ev">' + e.ev + '</span><span>' + e.html + '</span><time>' + hh + ':' + mm + '</time>';
      feedList.insertBefore(li, feedList.firstChild);
    });
  }

  /* ---------- theme ---------- */
  var reduceMotion = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  var themePref = document.documentElement.getAttribute("data-theme-pref") || "system";
  var systemDark = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  function resolvedTheme(){
    if (themePref === "dark" || themePref === "light") return themePref;
    return (systemDark && systemDark.matches) ? "dark" : "light";
  }
  function syncSwitch(sw){
    var ind = sw.querySelector(".ts-ind");
    var btns = sw.querySelectorAll("[data-theme-opt]");
    for (var i = 0; i < btns.length; i++){
      var on = btns[i].getAttribute("data-theme-opt") === themePref;
      btns[i].classList.toggle("on", on);
      btns[i].setAttribute("aria-pressed", on ? "true" : "false");
      if (on && ind){
        ind.style.width = btns[i].offsetWidth + "px";
        ind.style.height = btns[i].offsetHeight + "px";
        ind.style.transform = "translate(" + btns[i].offsetLeft + "px, " + btns[i].offsetTop + "px)";
      }
    }
  }
  function syncThemeControls(){
    var switches = document.querySelectorAll(".theme-switch");
    for (var i = 0; i < switches.length; i++) syncSwitch(switches[i]);
  }
  function paintTheme(){
    var r = resolvedTheme();
    document.documentElement.setAttribute("data-theme", r);
    document.documentElement.style.colorScheme = r;
    document.documentElement.style.backgroundColor = r === "dark" ? "#090D0B" : "#FFF7E9";
    var themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) themeMeta.setAttribute("content", r === "dark" ? "#090D0B" : "#FFF7E9");
    syncThemeControls();
  }
  function setThemePref(pref, ev){
    themePref = pref;
    document.documentElement.setAttribute("data-theme-pref", pref);
    try { window.localStorage.setItem("rizzbase-theme", pref); } catch (e) {}
    var root = document.documentElement;
    if (!reduceMotion && document.startViewTransition){
      var x = window.innerWidth / 2, y = 0;
      if (ev && typeof ev.clientX === "number" && ev.clientX){ x = ev.clientX; y = ev.clientY; }
      else if (ev && ev.currentTarget && ev.currentTarget.getBoundingClientRect){
        var r = ev.currentTarget.getBoundingClientRect();
        x = r.left + r.width / 2; y = r.top + r.height / 2;
      }
      root.style.setProperty("--vt-x", x + "px");
      root.style.setProperty("--vt-y", y + "px");
      document.startViewTransition(function(){ paintTheme(); });
    } else if (!reduceMotion){
      root.classList.add("theming");
      paintTheme();
      setTimeout(function(){ root.classList.remove("theming"); }, 420);
    } else {
      paintTheme();
    }
  }
  var themeBtns = document.querySelectorAll("[data-theme-opt]");
  for (var t = 0; t < themeBtns.length; t++){
    themeBtns[t].addEventListener("click", function(ev){ setThemePref(this.getAttribute("data-theme-opt"), ev); });
  }
  if (systemDark && systemDark.addEventListener){
    systemDark.addEventListener("change", function(){ if (themePref === "system") paintTheme(); });
  }

  /* ---------- sliding nav pill ---------- */
  var navPill = document.getElementById("navPill");
  function moveNavPill(){
    if (!navPill) return;
    var active = document.querySelector(".nav a.link.active");
    if (!active || active.offsetParent === null){ navPill.style.opacity = "0"; return; }
    navPill.style.opacity = "1";
    navPill.style.width = active.offsetWidth + "px";
    navPill.style.transform = "translate(" + active.offsetLeft + "px, -50%)";
  }

  /* ---------- skeletons ---------- */
  var skelTimers = {};
  function flashSkel(el){
    if (!el || reduceMotion) return;
    el.hidden = false;
    var key = el.id || "skel";
    if (skelTimers[key]) clearTimeout(skelTimers[key]);
    skelTimers[key] = setTimeout(function(){ el.hidden = true; }, 340);
  }

  /* ---------- docs scrollspy toc ---------- */
  var tocObserver = null;
  function buildToc(slug){
    var list = document.getElementById("tocList");
    if (!list) return;
    list.innerHTML = "";
    if (tocObserver){ tocObserver.disconnect(); tocObserver = null; }
    var art = document.querySelector('.doc[data-doc="' + slug + '"]');
    if (!art) return;
    var heads = art.querySelectorAll("h3");
    var links = [];
    for (var i = 0; i < heads.length; i++){
      (function(h, idx){
        if (!h.id) h.id = slug + "-s" + idx;
        var a = document.createElement("a");
        a.href = "#" + h.id;
        a.textContent = h.textContent;
        a.addEventListener("click", function(ev){
          ev.preventDefault();
          ev.stopPropagation();
          h.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
        });
        list.appendChild(a);
        links.push({ a: a, h: h });
      })(heads[i], i);
    }
    if ("IntersectionObserver" in window && links.length){
      tocObserver = new IntersectionObserver(function(entries){
        entries.forEach(function(en){
          if (en.isIntersecting){
            links.forEach(function(l){ l.a.classList.toggle("active", l.h === en.target); });
          }
        });
      }, { rootMargin: "-30% 0px -60% 0px" });
      links.forEach(function(l){ tocObserver.observe(l.h); });
    }
  }

  /* ---------- route + doc hooks ---------- */
  function onRouteShown(page){
    moveNavPill();
    if (page === "studio") flashSkel(document.getElementById("studioSkel"));
  }
  function onDocShown(slug){
    buildToc(slug);
    flashSkel(document.getElementById("docSkel"));
    flashSkel(document.getElementById("sideSkel"));
  }

  /* ---------- docs sidebar collapse ---------- */
  var docsCollapse = document.getElementById("docsCollapse");
  var docsGrid = document.getElementById("docsGrid");
  if (docsCollapse && docsGrid){
    if (window.innerWidth < 900){
      docsGrid.classList.add("side-collapsed");
      docsCollapse.setAttribute("aria-expanded", "false");
    }
    docsCollapse.addEventListener("click", function(){
      var collapsed = docsGrid.classList.toggle("side-collapsed");
      docsCollapse.setAttribute("aria-expanded", collapsed ? "false" : "true");
    });
  }

  /* ---------- studio sidebar states + tab skeletons ---------- */
  var sideItems = document.querySelectorAll(".side .item");
  for (var s = 0; s < sideItems.length; s++){
    sideItems[s].addEventListener("click", function(){
      var sibs = this.parentNode.querySelectorAll(".item");
      for (var q = 0; q < sibs.length; q++) sibs[q].classList.toggle("on", sibs[q] === this);
    });
  }
  var spBtns = document.querySelectorAll("[data-sp]");
  for (var p = 0; p < spBtns.length; p++){
    spBtns[p].addEventListener("click", function(){ flashSkel(document.getElementById("studioSkel")); });
  }

  /* ---------- copy buttons on code blocks ---------- */
  var copySvg = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="12" height="12" rx="2.5"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
  var checkSvg = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>';
  var blocks = document.querySelectorAll(".codeblock");
  for (var b = 0; b < blocks.length; b++){
    (function(block){
      var pre = block.querySelector("pre");
      if (!pre) return;
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cb-copy";
      btn.setAttribute("aria-label", "Copy code");
      btn.innerHTML = copySvg;
      btn.addEventListener("click", function(){
        copyText(pre.innerText || pre.textContent, function(){
          btn.classList.add("done");
          btn.innerHTML = checkSvg;
          setTimeout(function(){ btn.classList.remove("done"); btn.innerHTML = copySvg; }, 1600);
        });
      });
      block.appendChild(btn);
    })(blocks[b]);
  }

  /* ---------- command palette ---------- */
  var cmdk = document.getElementById("cmdk");
  var cmdkInput = document.getElementById("cmdkInput");
  var cmdkList = document.getElementById("cmdkList");
  var cmdkItems = [];
  function addCmdk(group, title, hint, run, icon){ cmdkItems.push({ group: group, title: title, hint: hint, run: run, icon: icon || "" }); }
  addCmdk("Pages", "Home", "Features and story", function(){ showRoute("home", ""); });
  addCmdk("Pages", "Studio Preview", "Sample data tour", function(){ showRoute("studio", ""); });
  addCmdk("Pages", "Compare", "Rizzbase, SQLite and SQLCipher", function(){ showRoute("compare", ""); });
  addCmdk("Pages", "Pricing", "Free local use", function(){ showRoute("pricing", ""); });
  addCmdk("Pages", "Privacy", "Policy in plain words", function(){ showRoute("privacy", ""); });
  var docTitles = { "overview": "Overview", "installation": "Installation", "studio": "Rizzbase Studio", "cli": "CLI", "go-sdk": "Go SDK", "node-sdk": "Node.js SDK", "python-sdk": "Python SDK", "events": "Append only Events", "format-v1": "V1 storage format", "format-v2": "V2 storage format", "project-scaling": "Project scaling", "benchmarks": "Benchmarks", "sdks": "SDKs in other languages", "security": "Security and limits" };
  docNames.forEach(function(slug){
    addCmdk("Guides", docTitles[slug] || slug, "Guide", function(){ showRoute("docs", slug); });
  });
  addCmdk("Actions", "Use light theme", "Appearance", function(){ setThemePref("light"); });
  addCmdk("Actions", "Use dark theme", "Appearance", function(){ setThemePref("dark"); });
  addCmdk("Actions", "Use system theme", "Appearance", function(){ setThemePref("system"); });
  addCmdk("Links", "GitHub", "Rizzbase/Rizzbase", function(){ window.open("https://github.com/Rizzbase/Rizzbase", "_blank", "noopener"); }, "ic-github");
  addCmdk("Links", "Microsoft Store", "Get Studio", function(){ window.open("https://apps.microsoft.com/detail/9NQ8QR91VZ52", "_blank", "noopener"); }, "ic-msstore");
  addCmdk("Links", "npm package", "rizzbase", function(){ window.open("https://www.npmjs.com/package/rizzbase", "_blank", "noopener"); }, "ic-npm");

  var cmdkVisible = [], cmdkActive = 0, lastFocus = null;
  function markCmdkActive(){
    var items = cmdkList.querySelectorAll(".cmdk-item");
    for (var i = 0; i < items.length; i++){
      items[i].classList.toggle("active", i === cmdkActive);
      if (i === cmdkActive && items[i].scrollIntoView) items[i].scrollIntoView({ block: "nearest" });
    }
  }
  function renderCmdk(){
    var q = (cmdkInput.value || "").toLowerCase();
    cmdkVisible = cmdkItems.filter(function(it){
      return !q || (it.title + " " + it.hint + " " + it.group).toLowerCase().indexOf(q) >= 0;
    });
    if (cmdkActive >= cmdkVisible.length) cmdkActive = 0;
    cmdkList.innerHTML = "";
    var lastGroup = "";
    cmdkVisible.forEach(function(it, idx){
      if (it.group !== lastGroup){
        lastGroup = it.group;
        var h = document.createElement("div");
        h.className = "cmdk-group";
        h.textContent = it.group;
        cmdkList.appendChild(h);
      }
      var el = document.createElement("button");
      el.type = "button";
      el.className = "cmdk-item" + (idx === cmdkActive ? " active" : "");
      el.setAttribute("role", "option");
      var titleSpan = document.createElement("span");
      titleSpan.textContent = it.title;
      var leftSpan = document.createElement("span");
      leftSpan.className = "ci";
      if (it.icon){
        var icSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        icSvg.setAttribute("class", "bic");
        icSvg.setAttribute("width", "16");
        icSvg.setAttribute("height", "16");
        icSvg.setAttribute("aria-hidden", "true");
        var icUse = document.createElementNS("http://www.w3.org/2000/svg", "use");
        icUse.setAttribute("href", "#" + it.icon);
        icSvg.appendChild(icUse);
        leftSpan.appendChild(icSvg);
      }
      leftSpan.appendChild(titleSpan);
      var hintSpan = document.createElement("small");
      hintSpan.textContent = it.hint;
      el.appendChild(leftSpan);
      el.appendChild(hintSpan);
      el.addEventListener("click", function(){ runCmdk(idx); });
      el.addEventListener("mousemove", function(){
        if (cmdkActive !== idx){ cmdkActive = idx; markCmdkActive(); }
      });
      cmdkList.appendChild(el);
    });
    if (!cmdkVisible.length){
      var e = document.createElement("div");
      e.className = "cmdk-empty";
      e.textContent = "No matches. Try a page name or a guide title.";
      cmdkList.appendChild(e);
    }
  }
  function runCmdk(idx){
    var it = cmdkVisible[idx];
    if (!it) return;
    closeCmdk();
    it.run();
  }
  function openCmdk(){
    if (!cmdk) return;
    lastFocus = document.activeElement;
    cmdk.hidden = false;
    document.body.style.overflow = "hidden";
    cmdkInput.value = "";
    cmdkActive = 0;
    renderCmdk();
    setTimeout(function(){ cmdkInput.focus(); }, 10);
  }
  function closeCmdk(){
    if (!cmdk) return;
    cmdk.hidden = true;
    document.body.style.overflow = "";
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }
  if (cmdk && cmdkInput){
    cmdkInput.addEventListener("input", function(){ cmdkActive = 0; renderCmdk(); });
    cmdkInput.addEventListener("keydown", function(ev){
      if (ev.key === "ArrowDown"){ ev.preventDefault(); cmdkActive = Math.min(cmdkActive + 1, cmdkVisible.length - 1); markCmdkActive(); }
      else if (ev.key === "ArrowUp"){ ev.preventDefault(); cmdkActive = Math.max(cmdkActive - 1, 0); markCmdkActive(); }
      else if (ev.key === "Enter"){ ev.preventDefault(); runCmdk(cmdkActive); }
    });
    var backdrop = cmdk.querySelector("[data-cmdk-close]");
    if (backdrop) backdrop.addEventListener("click", closeCmdk);
  }
  __glassOn(document,"keydown", function(ev){
    if ((ev.metaKey || ev.ctrlKey) && (ev.key === "k" || ev.key === "K")){
      ev.preventDefault();
      if (cmdk && cmdk.hidden) openCmdk(); else closeCmdk();
    } else if (ev.key === "Escape" && cmdk && !cmdk.hidden){
      closeCmdk();
    }
  });
  var searchBtn = document.getElementById("searchBtn");
  if (searchBtn) searchBtn.addEventListener("click", openCmdk);
  if (navToggle) navToggle.addEventListener("click", function(){ setTimeout(syncThemeControls, 40); });
  var mmSearch = document.getElementById("mmSearch");
  if (mmSearch) mmSearch.addEventListener("click", function(){
    if (navShell) navShell.classList.remove("open");
    if (navToggle) navToggle.setAttribute("aria-expanded", "false");
    openCmdk();
  });

  /* ---------- pause ambient motion when the tab is hidden ---------- */
  __glassOn(document,"visibilitychange", function(){
    document.body.classList.toggle("anim-paused", document.hidden);
  });

  /* ---------- layout sync ---------- */
  __glassOn(window,"resize", function(){ moveNavPill(); syncThemeControls(); });
  if (document.fonts && document.fonts.ready){
    document.fonts.ready.then(function(){ moveNavPill(); syncThemeControls(); });
  }
  paintTheme();
  moveNavPill();

  /* ---------- UX fix pass: keyboard, focus and dismissal ---------- */
  /* Tab groups: roving tabindex plus arrow, Home and End keys */
  function syncTabStops(){
    var lists = document.querySelectorAll('[role="tablist"]');
    for (var i = 0; i < lists.length; i++){
      var tabs = lists[i].querySelectorAll('[role="tab"]');
      for (var j = 0; j < tabs.length; j++){
        tabs[j].tabIndex = tabs[j].getAttribute("aria-selected") === "true" ? 0 : -1;
      }
    }
  }
  var tablists = document.querySelectorAll('[role="tablist"]');
  for (var tl = 0; tl < tablists.length; tl++){
    (function(list){
      list.addEventListener("click", function(){ setTimeout(syncTabStops, 0); });
      list.addEventListener("keydown", function(ev){
        if (["ArrowRight", "ArrowLeft", "Home", "End"].indexOf(ev.key) < 0) return;
        var tabs = list.querySelectorAll('[role="tab"]');
        var arr = [];
        for (var a = 0; a < tabs.length; a++) arr.push(tabs[a]);
        var idx = arr.indexOf(document.activeElement);
        if (idx < 0) return;
        ev.preventDefault();
        var next = idx;
        if (ev.key === "ArrowRight") next = (idx + 1) % arr.length;
        else if (ev.key === "ArrowLeft") next = (idx - 1 + arr.length) % arr.length;
        else if (ev.key === "Home") next = 0;
        else if (ev.key === "End") next = arr.length - 1;
        arr[next].focus();
        arr[next].click();
      });
    })(tablists[tl]);
  }
  syncTabStops();

  /* Studio collection rows: operable by keyboard, state announced */
  var studioItems = document.querySelectorAll('[data-page="studio"] .side .item');
  function syncStudioPressed(){
    for (var u = 0; u < studioItems.length; u++){
      studioItems[u].setAttribute("aria-pressed", studioItems[u].classList.contains("on") ? "true" : "false");
    }
  }
  for (var si = 0; si < studioItems.length; si++){
    studioItems[si].setAttribute("tabindex", "0");
    studioItems[si].setAttribute("role", "button");
    studioItems[si].addEventListener("keydown", function(ev){
      if (ev.key === "Enter" || ev.key === " "){ ev.preventDefault(); this.click(); }
    });
    studioItems[si].addEventListener("click", function(){ setTimeout(syncStudioPressed, 0); });
  }
  syncStudioPressed();

  /* Command palette: keep Tab focus inside the dialog while it is open */
  if (cmdk){
    cmdk.addEventListener("keydown", function(ev){
      if (ev.key !== "Tab") return;
      var focusables = [cmdkInput];
      var items = cmdkList.querySelectorAll(".cmdk-item");
      for (var f = 0; f < items.length; f++) focusables.push(items[f]);
      var idx = focusables.indexOf(document.activeElement);
      ev.preventDefault();
      if (ev.shiftKey) idx = idx <= 0 ? focusables.length - 1 : idx - 1;
      else idx = idx < 0 || idx === focusables.length - 1 ? 0 : idx + 1;
      focusables[idx].focus();
    });
  }

  /* Mobile menu: Escape or a tap outside closes it, focus returns to the toggle */
  function closeMobileMenu(refocus){
    if (!navShell || !navShell.classList.contains("open")) return;
    navShell.classList.remove("open");
    if (navToggle){
      navToggle.setAttribute("aria-expanded", "false");
      if (refocus) navToggle.focus();
    }
  }
  __glassOn(document,"keydown", function(ev){
    if (ev.key === "Escape") closeMobileMenu(true);
  });
  __glassOn(document,"click", function(ev){
    if (navShell && navShell.classList.contains("open") && !navShell.contains(ev.target)) closeMobileMenu(false);
  });

  /* Shortcut hint matches the platform: Ctrl K off Mac, command K on Mac */
  var isMac = /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent || "");
  if (!isMac){
    var sbKbd = document.querySelector(".search-btn kbd");
    if (sbKbd) sbKbd.textContent = "Ctrl K";
    var mmArr = document.querySelector("#mmSearch .arr");
    if (mmArr) mmArr.textContent = "Ctrl K";
    var dc = document.querySelector(".docs-count");
    if (dc) dc.textContent = dc.textContent.replace("⌘K", "Ctrl K");
  }

  render();

}
