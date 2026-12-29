import QtQuick
import Quickshell
import Quickshell.Io
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Model.js" as Model

Panel {
  id: root
  moduleName: "io.github.lusor-ai.lusor-phones"
  ipcTarget: "io.github.lusor-ai.lusor-phones"

  property var localDevices: []
  property var cloudDevices: []
  property var allDevices: []
  property int readyCount: 0
  property int totalCount: 0
  property int selectedIndex: 0
  property bool cursorActive: false
  property bool pollActive: false
  property bool refreshing: false
  property string localBackend: "unknown"
  property string cloudState: "disabled"
  property string cloudError: ""
  property string statusBanner: ""
  property bool statusIsError: false

  readonly property int pollIntervalMs: Math.max(5, Math.min(300, Number(setting("pollSeconds", 15)) || 15)) * 1000
  readonly property bool showCount: setting("showCount", true) !== false
  readonly property bool includeCloud: setting("includeCloud", true) !== false
  readonly property string configuredApiUrl: String(setting("apiUrl", Model.DEFAULT_API_ORIGIN) || Model.DEFAULT_API_ORIGIN)
  readonly property bool vertical: Boolean(root.bar && root.bar.vertical)
  readonly property color panelForeground: root.bar ? root.bar.foreground : Commons.Color.foreground
  readonly property string panelFontFamily: root.bar ? root.bar.fontFamily : Style.font.family

  readonly property string homeDir: Quickshell.env("HOME") || ""
  readonly property string cachePath: {
    var base = Quickshell.env("XDG_CACHE_HOME") || (root.homeDir + "/.cache")
    return base + "/omarchy/io.github.lusor-ai.lusor-phones.json"
  }
  readonly property string picturesDir: Quickshell.env("XDG_PICTURES_DIR") || (root.homeDir + "/Pictures")

  function pokeIdle() {
    pollActive = true
    idleTimer.restart()
  }

  function showStatus(message, isError) {
    statusBanner = Model.cleanText(message, 120)
    statusIsError = Boolean(isError)
    if (statusBanner) bannerTimer.restart()
  }

  function rebuildDevices() {
    var merged = Model.mergeDevices(localDevices, cloudDevices)
    allDevices = merged.all
    readyCount = merged.readyCount
    totalCount = merged.totalCount
    selectedIndex = Model.clampIndex(selectedIndex, allDevices.length)
  }

  function applyCache(text) {
    try {
      var data = JSON.parse(String(text || "{}"))
      if (!data || typeof data !== "object") return
      if (Array.isArray(data.localDevices)) localDevices = data.localDevices.slice(0, Model.MAX_DEVICES)
      if (Array.isArray(data.cloudDevices)) {
        cloudDevices = data.cloudDevices.filter(function(d) {
          if (!d || typeof d !== "object") return false
          if (String(d.tier || "").trim().toLowerCase() === "byod") return false
          if (/^(?:cloud\s*\(\s*)?byod(?:\s*\))?$/i.test(String(d.transportLabel || "").trim())) return false
          return true
        }).slice(0, Model.MAX_DEVICES)
      }
      if (typeof data.localBackend === "string") localBackend = data.localBackend
      if (typeof data.cloudState === "string") cloudState = data.cloudState
      rebuildDevices()
    } catch (e) {}
  }

  function writeCache() {
    try {
      cacheFile.setText(JSON.stringify({
        localDevices: localDevices,
        cloudDevices: cloudDevices,
        localBackend: localBackend,
        cloudState: cloudState
      }))
    } catch (e) {}
  }

  function refresh() {
    refreshing = true
    if (!phoneProc.running && !adbProc.running) {
      phoneProc.running = true
    }
    refreshCloud()
  }

  function userRefresh() {
    pokeIdle()
    refresh()
  }

  function refreshCloud() {
    if (!includeCloud) {
      cloudDevices = []
      cloudState = "disabled"
      cloudError = ""
      rebuildDevices()
      return
    }
    var rawApiKey = String(Quickshell.env("LUSOR_API_KEY") || "")
    if (!rawApiKey.trim()) {
      cloudDevices = []
      cloudState = "unconfigured"
      cloudError = ""
      rebuildDevices()
      return
    }
    if (cloudProc.running) return
    var envUrl = String(Quickshell.env("LUSOR_API_URL") || "").trim()
    var cfgCheck = Model.buildCloudCurlConfig(envUrl || configuredApiUrl, rawApiKey)
    if (!cfgCheck.ok) {
      cloudDevices = []
      cloudState = "error"
      cloudError = cfgCheck.error
      rebuildDevices()
      return
    }
    cloudProc.pendingConfig = cfgCheck.config
    cloudProc.stdinEnabled = true
    cloudProc.running = true
  }

  function moveCursor(delta) {
    pokeIdle()
    if (allDevices.length === 0) return
    cursorActive = true
    selectedIndex = Model.moveIndex(selectedIndex, delta, allDevices.length)
  }

  function activateSelected() {
    if (selectedIndex < 0 || selectedIndex >= allDevices.length) return
    var device = allDevices[selectedIndex]
    if (!device) return
    if (device.source === "cloud") {
      runDeviceAction(device, "open-dashboard")
    } else if (device.canScreenshot) {
      runDeviceAction(device, "screenshot")
    } else if (device.canKey) {
      runDeviceAction(device, "home")
    }
  }

  function openDashboard() {
    pokeIdle()
    if (actionProc.running) return
    actionProc.pendingCommand = "xdg-open"
    actionProc.pendingMessage = "Opened Lusor dashboard"
    actionProc.command = ["xdg-open", Model.DASHBOARD_URL]
    actionProc.running = true
    root.close()
  }

  function runDeviceAction(device, action) {
    pokeIdle()
    if (!device || actionProc.running) return
    var outPath = ""
    if (action === "screenshot") {
      var stamp = Qt.formatDateTime(new Date(), "yyyyMMdd-hhmmss")
      var safeName = Model.sanitizeFileSegment(device.label || device.id)
      outPath = root.picturesDir + "/lusor-" + safeName + "-" + stamp + ".png"
    }
    var argv = Model.buildActionArgv(device, action, outPath)
    if (!argv) {
      showStatus("Action unavailable for " + (device.label || "device"), true)
      return
    }
    if (action === "screenshot") {
      var displayPath = root.homeDir && outPath.indexOf(root.homeDir) === 0
        ? "~" + outPath.slice(root.homeDir.length)
        : outPath
      actionProc.pendingMessage = "Saved screenshot to " + displayPath
    } else if (action === "home") {
      actionProc.pendingMessage = "Sent Home to " + device.label
    } else if (action === "back") {
      actionProc.pendingMessage = "Sent Back to " + device.label
    } else {
      actionProc.pendingMessage = "Opened " + device.label + " in dashboard"
    }
    actionProc.pendingCommand = argv[0] || ""
    actionProc.command = argv
    actionProc.running = true
    if (action === "open-dashboard") root.close()
  }

  function statusColorFor(device) {
    if (!device) return Commons.Color.muted
    if (device.ready) return Commons.Color.accent
    if (device.paused || device.state === "unauthorized" || device.state === "no permissions") {
      return Commons.Color.warning
    }
    return Commons.Color.urgent
  }

  onOpenedChanged: {
    if (opened) {
      cursorActive = false
      userRefresh()
    } else {
      pollActive = false
      idleTimer.stop()
    }
  }

  implicitWidth: button.implicitWidth
  implicitHeight: button.implicitHeight

  Process {
    id: phoneProc
    property int runId: 0
    property bool sawExit: false
    property string collected: ""
    property bool stdoutDone: false
    property bool procExited: false
    property int lastExitCode: -1
    command: ["phone", "devices", "--json"]
    onRunningChanged: {
      if (running) {
        runId = runId + 1
        sawExit = false
        collected = ""
        stdoutDone = false
        procExited = false
        lastExitCode = -1
      } else if (!sawExit) {
        var failedRunId = runId
        Qt.callLater(function() {
          if (phoneProc.runId !== failedRunId || phoneProc.running || phoneProc.sawExit) return
          phoneProc.collected = ""
          if (!adbProc.running) adbProc.running = true
        })
      }
    }
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: {
        phoneProc.collected = text
        phoneProc.stdoutDone = true
        phoneProc.maybeFinish()
      }
    }
    onExited: function(exitCode) {
      phoneProc.sawExit = true
      phoneProc.lastExitCode = exitCode
      phoneProc.procExited = true
      phoneProc.maybeFinish()
    }
    function maybeFinish() {
      if (!procExited) return
      if (lastExitCode !== 0) {
        collected = ""
        if (!adbProc.running) adbProc.running = true
        return
      }
      if (!stdoutDone) return
      var parsed = Model.parsePhoneCliDevices(collected)
      collected = ""
      if (parsed.ok) {
        root.localBackend = "phone-cli"
        root.localDevices = parsed.devices
        root.refreshing = false
        root.rebuildDevices()
        root.writeCache()
      } else if (!adbProc.running) {
        adbProc.running = true
      }
    }
  }

  Process {
    id: adbProc
    property int runId: 0
    property bool sawExit: false
    property string collected: ""
    property bool stdoutDone: false
    property bool procExited: false
    property int lastExitCode: -1
    command: ["adb", "devices", "-l"]
    onRunningChanged: {
      if (running) {
        runId = runId + 1
        sawExit = false
        collected = ""
        stdoutDone = false
        procExited = false
        lastExitCode = -1
      } else if (!sawExit) {
        var failedRunId = runId
        Qt.callLater(function() {
          if (adbProc.runId !== failedRunId || adbProc.running || adbProc.sawExit) return
          adbProc.collected = ""
          root.localBackend = "none"
          root.localDevices = []
          root.refreshing = false
          root.rebuildDevices()
          root.writeCache()
        })
      }
    }
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: {
        adbProc.collected = text
        adbProc.stdoutDone = true
        adbProc.maybeFinish()
      }
    }
    onExited: function(exitCode) {
      adbProc.sawExit = true
      adbProc.lastExitCode = exitCode
      adbProc.procExited = true
      adbProc.maybeFinish()
    }
    function maybeFinish() {
      if (!procExited) return
      if (lastExitCode !== 0) {
        collected = ""
        root.localBackend = "none"
        root.localDevices = []
        root.refreshing = false
        root.rebuildDevices()
        root.writeCache()
        return
      }
      if (!stdoutDone) return
      root.localBackend = "adb"
      root.localDevices = Model.parseAdbDevices(collected)
      collected = ""
      root.refreshing = false
      root.rebuildDevices()
      root.writeCache()
    }
  }

  Process {
    id: cloudProc
    property int runId: 0
    property bool sawExit: false
    property string pendingConfig: ""
    property string collected: ""
    property bool stdoutDone: false
    property bool procExited: false
    property int lastExitCode: -1
    command: Model.buildCloudCurlArgv()
    onRunningChanged: {
      if (running) {
        runId = runId + 1
        sawExit = false
        collected = ""
        stdoutDone = false
        procExited = false
        lastExitCode = -1
        var cfg = pendingConfig
        pendingConfig = ""
        write(cfg)
        stdinEnabled = false
      } else if (!sawExit) {
        var failedRunId = runId
        Qt.callLater(function() {
          if (cloudProc.runId !== failedRunId || cloudProc.running || cloudProc.sawExit) return
          cloudProc.pendingConfig = ""
          cloudProc.collected = ""
          cloudProc.stdinEnabled = false
          root.cloudState = "error"
          root.cloudError = "curl not found on PATH"
          root.rebuildDevices()
          root.writeCache()
        })
      }
    }
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: {
        cloudProc.collected = text
        cloudProc.stdoutDone = true
        cloudProc.maybeFinish()
      }
    }
    onExited: function(exitCode) {
      cloudProc.sawExit = true
      cloudProc.lastExitCode = exitCode
      cloudProc.procExited = true
      cloudProc.maybeFinish()
    }
    function maybeFinish() {
      if (!procExited) return
      if (lastExitCode !== 0) {
        collected = ""
        root.cloudState = "error"
        root.cloudError = lastExitCode === 28
          ? "Lusor Cloud request timed out"
          : "Lusor Cloud unreachable"
        root.rebuildDevices()
        root.writeCache()
        return
      }
      if (!stdoutDone) return
      var http = Model.parseCurlHttpOutput(collected)
      collected = ""
      if (!http.ok) {
        if (http.status === 401 || http.status === 403 || (http.status >= 300 && http.status < 400)) {
          root.cloudDevices = []
        }
        root.cloudState = "error"
        root.cloudError = http.error
      } else {
        var parsed = Model.parseCloudDevices(http.body)
        if (!parsed.ok) {
          root.cloudDevices = []
          root.cloudState = "error"
          root.cloudError = "Unexpected Lusor Cloud response"
        } else {
          root.cloudDevices = parsed.devices
          root.cloudState = "ok"
          root.cloudError = ""
        }
      }
      root.rebuildDevices()
      root.writeCache()
    }
  }

  Process {
    id: actionProc
    property int runId: 0
    property bool sawExit: false
    property string pendingCommand: ""
    property string pendingMessage: ""
    onRunningChanged: {
      if (running) {
        runId = runId + 1
        sawExit = false
      } else if (!sawExit) {
        var failedRunId = runId
        Qt.callLater(function() {
          if (actionProc.runId !== failedRunId || actionProc.running || actionProc.sawExit) return
          var cmd = actionProc.pendingCommand || "Command"
          actionProc.pendingCommand = ""
          actionProc.pendingMessage = ""
          root.showStatus(cmd + " not found on PATH", true)
        })
      }
    }
    onExited: function(exitCode) {
      actionProc.sawExit = true
      if (exitCode === 0) {
        root.showStatus(actionProc.pendingMessage || "Done", false)
      } else {
        root.showStatus("Command failed (exit " + String(exitCode) + ")", true)
      }
      actionProc.pendingCommand = ""
      actionProc.pendingMessage = ""
    }
  }

  Timer {
    interval: root.pollIntervalMs
    running: root.opened && root.pollActive
    repeat: true
    onTriggered: root.refresh()
  }

  Timer {
    id: idleTimer
    interval: 60000
    onTriggered: root.pollActive = false
  }

  Timer {
    id: bannerTimer
    interval: 5000
    onTriggered: root.statusBanner = ""
  }

  FileView {
    id: cacheFile
    path: root.cachePath
    watchChanges: false
    printErrors: false
    onLoaded: root.applyCache(text())
  }

  WidgetButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    text: Model.barLabel(root.readyCount, root.showCount, root.vertical)
    fixedWidth: root.vertical ? -1 : (root.showCount && root.readyCount > 0 ? Style.space(42) : Style.space(27))
    fixedHeight: root.vertical ? Style.space(26) : -1
    tooltipText: Model.barTooltip(root.localDevices.length, root.cloudDevices.length, root.readyCount, root.localBackend, root.cloudState)
    onPressed: function() { root.toggle() }
  }

  KeyboardPanel {
    id: panel
    anchorItem: button
    owner: root
    bar: root.bar
    open: root.opened
    focusTarget: keyCatcher
    contentWidth: panel.fittedContentWidth(Style.space(380))
    contentHeight: panel.fittedContentHeight(column.implicitHeight)

    PanelKeyCatcher {
      id: keyCatcher
      anchors.fill: parent
      onMoveRequested: function(dx, dy) {
        if (dy !== 0) root.moveCursor(dy)
        else if (dx !== 0) root.moveCursor(dx)
      }
      onActivateRequested: root.activateSelected()
      onCloseRequested: root.close()
      onTabRequested: function(direction) { root.switchPanel(direction) }
      onTextKey: function(t) {
        if (t === "r" || t === "R") root.userRefresh()
      }

      Column {
        id: column
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
        spacing: Style.space(10)

        // Header
        Item {
          width: parent.width
          implicitHeight: Math.max(titleCol.implicitHeight, headerActions.implicitHeight)

          Column {
            id: titleCol
            anchors.left: parent.left
            anchors.right: headerActions.left
            anchors.rightMargin: Style.space(8)
            anchors.verticalCenter: parent.verticalCenter
            spacing: Style.space(2)

            Text {
              textFormat: Text.PlainText
              width: parent.width
              elide: Text.ElideRight
              text: "Lusor Phones"
              color: root.panelForeground
              font.family: root.panelFontFamily
              font.pixelSize: Style.font.title
              font.bold: true
            }

            Text {
              textFormat: Text.PlainText
              width: parent.width
              elide: Text.ElideRight
              text: root.refreshing
                ? "Scanning local and cloud devices..."
                : (root.totalCount === 0
                  ? "No devices detected"
                  : (root.cloudDevices.length > 0 ? "Local & Cloud · " : "Local · ") + String(root.readyCount) + " online")
              color: Commons.Color.muted
              font.family: root.panelFontFamily
              font.pixelSize: Style.font.caption
            }
          }

          Row {
            id: headerActions
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            spacing: Style.space(4)

            PanelActionButton {
              iconText: "󰑐"
              tooltipText: "Refresh devices (r)"
              foreground: root.panelForeground
              fontFamily: root.panelFontFamily
              onClicked: root.userRefresh()
            }

            PanelActionButton {
              iconText: "󰏌"
              tooltipText: "Open Lusor dashboard"
              foreground: root.panelForeground
              fontFamily: root.panelFontFamily
              onClicked: root.openDashboard()
            }
          }
        }

        // Action feedback banner
        Rectangle {
          visible: root.statusBanner !== ""
          width: parent.width
          implicitHeight: bannerText.implicitHeight + Style.space(10)
          radius: Style.cornerRadius
          color: Style.hoverFillFor(root.statusIsError ? Commons.Color.urgent : Commons.Color.accent, root.panelForeground)

          Text {
            id: bannerText
            textFormat: Text.PlainText
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            anchors.margins: Style.space(8)
            wrapMode: Text.Wrap
            text: root.statusBanner
            color: root.statusIsError ? Commons.Color.urgent : root.panelForeground
            font.family: root.panelFontFamily
            font.pixelSize: Style.font.caption
          }
        }

        // Local devices section
        Column {
          visible: root.localDevices.length > 0
          width: parent.width
          spacing: Style.space(6)

          PanelSectionHeader {
            text: "LOCAL DEVICES"
            foreground: root.panelForeground
            fontFamily: root.panelFontFamily
          }

          Repeater {
            model: root.opened ? root.localDevices : []
            delegate: Rectangle {
              required property var modelData
              required property int index
              readonly property int globalIdx: index
              readonly property bool focused: root.cursorActive && root.selectedIndex === globalIdx

              width: column.width
              implicitHeight: localRowContent.implicitHeight + Style.space(12)
              radius: Style.cornerRadius
              color: focused || localHover.containsMouse
                ? Style.hoverFillFor(root.panelForeground, Commons.Color.accent)
                : "transparent"
              border.width: focused ? 1 : 0
              border.color: Commons.Color.accent

              MouseArea {
                id: localHover
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onEntered: {
                  root.cursorActive = true
                  root.selectedIndex = globalIdx
                }
                onClicked: {
                  root.selectedIndex = globalIdx
                  root.activateSelected()
                }
              }

              Item {
                id: localRowContent
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.verticalCenter: parent.verticalCenter
                anchors.leftMargin: Style.space(8)
                anchors.rightMargin: Style.space(6)
                implicitHeight: Math.max(localMeta.implicitHeight, localActions.implicitHeight)

                Text {
                  id: localGlyph
                  textFormat: Text.PlainText
                  anchors.left: parent.left
                  anchors.verticalCenter: parent.verticalCenter
                  text: Model.platformIcon(modelData.platform)
                  color: root.statusColorFor(modelData)
                  font.family: root.panelFontFamily
                  font.pixelSize: Style.font.icon + Style.space(2)
                }

                Column {
                  id: localMeta
                  anchors.left: localGlyph.right
                  anchors.leftMargin: Style.space(8)
                  anchors.right: localActions.left
                  anchors.rightMargin: Style.space(6)
                  anchors.verticalCenter: parent.verticalCenter
                  spacing: Style.space(2)

                  Row {
                    width: parent.width
                    spacing: Style.space(6)

                    Text {
                      textFormat: Text.PlainText
                      text: modelData.label
                      elide: Text.ElideRight
                      width: Math.min(implicitWidth, parent.width - statusBadge.implicitWidth - Style.space(6))
                      color: root.panelForeground
                      font.family: root.panelFontFamily
                      font.pixelSize: Style.font.bodySmall
                      font.bold: true
                    }

                    Text {
                      id: statusBadge
                      textFormat: Text.PlainText
                      text: Model.deviceStatusLabel(modelData)
                      color: root.statusColorFor(modelData)
                      font.family: root.panelFontFamily
                      font.pixelSize: Style.font.caption
                      anchors.verticalCenter: parent.verticalCenter
                    }
                  }

                  Text {
                    textFormat: Text.PlainText
                    width: parent.width
                    elide: Text.ElideRight
                    text: Model.deviceSubtitle(modelData)
                    color: Commons.Color.muted
                    font.family: root.panelFontFamily
                    font.pixelSize: Style.font.caption
                  }

                  Text {
                    visible: modelData.recoveryHint !== ""
                    textFormat: Text.PlainText
                    width: parent.width
                    wrapMode: Text.Wrap
                    text: modelData.recoveryHint
                    color: Commons.Color.warning
                    font.family: root.panelFontFamily
                    font.pixelSize: Style.font.caption
                  }
                }

                Row {
                  id: localActions
                  anchors.right: parent.right
                  anchors.verticalCenter: parent.verticalCenter
                  spacing: Style.space(2)

                  PanelActionButton {
                    visible: modelData.canScreenshot
                    iconText: "󰄀"
                    tooltipText: "Capture screenshot"
                    foreground: root.panelForeground
                    fontFamily: root.panelFontFamily
                    onClicked: root.runDeviceAction(modelData, "screenshot")
                  }

                  PanelActionButton {
                    visible: modelData.canKey
                    iconText: "󰋜"
                    tooltipText: "Press Home"
                    foreground: root.panelForeground
                    fontFamily: root.panelFontFamily
                    onClicked: root.runDeviceAction(modelData, "home")
                  }

                  PanelActionButton {
                    visible: modelData.canKey
                    iconText: "󰁍"
                    tooltipText: "Press Back"
                    foreground: root.panelForeground
                    fontFamily: root.panelFontFamily
                    onClicked: root.runDeviceAction(modelData, "back")
                  }
                }
              }
            }
          }
        }

        PanelSeparator {
          visible: root.localDevices.length > 0 && (root.cloudDevices.length > 0 || root.cloudState === "error")
          foreground: root.panelForeground
        }

        // Cloud devices section
        Column {
          visible: root.cloudDevices.length > 0 || root.cloudState === "error"
          width: parent.width
          spacing: Style.space(6)

          PanelSectionHeader {
            text: "LUSOR CLOUD"
            foreground: root.panelForeground
            fontFamily: root.panelFontFamily
          }

          Text {
            visible: root.cloudState === "error" && root.cloudError !== ""
            textFormat: Text.PlainText
            width: parent.width
            wrapMode: Text.Wrap
            text: root.cloudError
            color: Commons.Color.warning
            font.family: root.panelFontFamily
            font.pixelSize: Style.font.caption
          }

          Repeater {
            model: root.opened ? root.cloudDevices : []
            delegate: Rectangle {
              required property var modelData
              required property int index
              readonly property int globalIdx: root.localDevices.length + index
              readonly property bool focused: root.cursorActive && root.selectedIndex === globalIdx

              width: column.width
              implicitHeight: cloudRowContent.implicitHeight + Style.space(12)
              radius: Style.cornerRadius
              color: focused || cloudHover.containsMouse
                ? Style.hoverFillFor(root.panelForeground, Commons.Color.accent)
                : "transparent"
              border.width: focused ? 1 : 0
              border.color: Commons.Color.accent

              MouseArea {
                id: cloudHover
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onEntered: {
                  root.cursorActive = true
                  root.selectedIndex = globalIdx
                }
                onClicked: {
                  root.selectedIndex = globalIdx
                  root.runDeviceAction(modelData, "open-dashboard")
                }
              }

              Item {
                id: cloudRowContent
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.verticalCenter: parent.verticalCenter
                anchors.leftMargin: Style.space(8)
                anchors.rightMargin: Style.space(6)
                implicitHeight: Math.max(cloudMeta.implicitHeight, cloudActions.implicitHeight)

                Text {
                  id: cloudGlyph
                  textFormat: Text.PlainText
                  anchors.left: parent.left
                  anchors.verticalCenter: parent.verticalCenter
                  text: "󰅟"
                  color: root.statusColorFor(modelData)
                  font.family: root.panelFontFamily
                  font.pixelSize: Style.font.icon + Style.space(2)
                }

                Column {
                  id: cloudMeta
                  anchors.left: cloudGlyph.right
                  anchors.leftMargin: Style.space(8)
                  anchors.right: cloudActions.left
                  anchors.rightMargin: Style.space(6)
                  anchors.verticalCenter: parent.verticalCenter
                  spacing: Style.space(2)

                  Row {
                    width: parent.width
                    spacing: Style.space(6)

                    Text {
                      textFormat: Text.PlainText
                      text: modelData.label
                      elide: Text.ElideRight
                      width: Math.min(implicitWidth, parent.width - cloudBadge.implicitWidth - Style.space(6))
                      color: root.panelForeground
                      font.family: root.panelFontFamily
                      font.pixelSize: Style.font.bodySmall
                      font.bold: true
                    }

                    Text {
                      id: cloudBadge
                      textFormat: Text.PlainText
                      text: Model.deviceStatusLabel(modelData)
                      color: root.statusColorFor(modelData)
                      font.family: root.panelFontFamily
                      font.pixelSize: Style.font.caption
                      anchors.verticalCenter: parent.verticalCenter
                    }
                  }

                  Text {
                    textFormat: Text.PlainText
                    width: parent.width
                    elide: Text.ElideRight
                    text: Model.deviceSubtitle(modelData)
                    color: Commons.Color.muted
                    font.family: root.panelFontFamily
                    font.pixelSize: Style.font.caption
                  }
                }

                Row {
                  id: cloudActions
                  anchors.right: parent.right
                  anchors.verticalCenter: parent.verticalCenter
                  spacing: Style.space(2)

                  PanelActionButton {
                    iconText: "󰈈"
                    tooltipText: "Open Live View"
                    foreground: root.panelForeground
                    fontFamily: root.panelFontFamily
                    onClicked: root.runDeviceAction(modelData, "open-dashboard")
                  }
                }
              }
            }
          }
        }

        // Empty state
        Column {
          visible: root.totalCount === 0 && !root.refreshing
          width: parent.width
          spacing: Style.space(6)

          Text {
            textFormat: Text.PlainText
            width: parent.width
            wrapMode: Text.Wrap
            text: root.localBackend === "none"
              ? "Add phone-cli (github.com/lusor-ai/phone-cli) or adb to PATH for local phones, or export LUSOR_API_KEY for Lusor Cloud."
              : "Connect an iPhone or Android device over Wi-Fi or USB, or export LUSOR_API_KEY to list Lusor Cloud Phones."
            color: Commons.Color.muted
            font.family: root.panelFontFamily
            font.pixelSize: Style.font.caption
          }

          Button {
            width: parent.width
            text: "Open Lusor Dashboard"
            iconText: "󰏌"
            fontSize: Style.font.bodySmall
            foreground: root.panelForeground
            fontFamily: root.panelFontFamily
            bordered: true
            onClicked: root.openDashboard()
          }
        }

        PanelSeparator {
          foreground: root.panelForeground
        }

        // Footer hint + Open Dashboard link
        Item {
          width: parent.width
          implicitHeight: Math.max(footerHints.implicitHeight, footerDash.implicitHeight)

          Text {
            id: footerHints
            textFormat: Text.PlainText
            anchors.left: parent.left
            anchors.right: footerDash.left
            anchors.rightMargin: Style.space(8)
            anchors.verticalCenter: parent.verticalCenter
            elide: Text.ElideRight
            text: "↑↓ navigate · ↵ screenshot · r refresh · Esc close"
            color: Commons.Color.muted
            font.family: root.panelFontFamily
            font.pixelSize: Style.font.caption
          }

          Text {
            id: footerDash
            textFormat: Text.PlainText
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            text: "Open Dashboard ↗"
            color: dashHover.containsMouse ? Commons.Color.accent : Commons.Color.muted
            font.family: root.panelFontFamily
            font.pixelSize: Style.font.caption

            MouseArea {
              id: dashHover
              anchors.fill: parent
              hoverEnabled: true
              cursorShape: Qt.PointingHandCursor
              onClicked: root.openDashboard()
            }
          }
        }
      }
    }
  }
}
