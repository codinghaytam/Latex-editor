"""Run LatexEditor in its own desktop window. No web browser is involved.

The API server runs in a background thread and a Qt window shows the UI. Qt ships its own web view.
"""

from __future__ import annotations

import hashlib
import signal
import socket
import sys
import threading
import time
from pathlib import Path

import shiboken6
from PySide6.QtCore import QByteArray, QSettings, QSize, QStandardPaths, Qt, QTimer, QUrl, Signal
from PySide6.QtGui import QCloseEvent, QColor, QDesktopServices, QIcon, QKeySequence, QShortcut
from PySide6.QtNetwork import QLocalServer, QLocalSocket
from PySide6.QtWebEngineCore import (
    QWebEngineDownloadRequest,
    QWebEngineNewWindowRequest,
    QWebEnginePage,
    QWebEngineProfile,
    QWebEngineSettings,
)
from PySide6.QtWebEngineWidgets import QWebEngineView
from PySide6.QtWidgets import QApplication, QFileDialog, QMainWindow, QMessageBox

from app.config import Settings

APP_NAME = "LatexEditor"
# The UI keeps its theme and layout per address, so the port should stay the same between runs.
DESKTOP_PORT = 47615
NAVY = "#101823"
START_TIMEOUT_S = 30.0
SAVE_ON_CLOSE_MS = 300
EXTERNAL_SCHEMES = ("http", "https", "mailto")


def bind_socket(port: int | None) -> socket.socket:
    """Listen on this computer only, on `port` if it is free and on any free port otherwise."""
    for candidate in (port or DESKTOP_PORT, 0):
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        if sys.platform != "win32":
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            sock.bind(("127.0.0.1", candidate))
            return sock
        except OSError:
            sock.close()
    raise OSError("No free port on this computer.")


class ServerThread:
    """The API server, stopped cleanly so that no LaTeX process outlives the window."""

    def __init__(self, sock: socket.socket) -> None:
        import uvicorn

        # log_config=None: without a console (pythonw) uvicorn's own log setup fails.
        self._server = uvicorn.Server(
            uvicorn.Config(
                "app.main:app",
                loop="asyncio",
                log_config=None,
                timeout_graceful_shutdown=3,
            )
        )
        self._sock = sock
        self._thread = threading.Thread(target=self._run, name="api-server", daemon=True)

    def _run(self) -> None:
        self._server.run(sockets=[self._sock])

    def start(self) -> bool:
        self._thread.start()
        deadline = time.monotonic() + START_TIMEOUT_S
        while time.monotonic() < deadline and self._thread.is_alive():
            if self._server.started:
                return True
            time.sleep(0.02)
        return False

    def stop(self) -> None:
        self._server.should_exit = True
        self._thread.join(timeout=10)


class Page(QWebEnginePage):
    """Keeps the window on the app and gives its dialogs the app's name."""

    def __init__(self, profile: QWebEngineProfile, home: QUrl, parent: QWebEngineView) -> None:
        super().__init__(profile, parent)
        self._home = home

    def is_own(self, url: QUrl) -> bool:
        return url.scheme() == "http" and url.host() == self._home.host() and url.port() == self._home.port()

    def acceptNavigationRequest(self, url: QUrl, kind: QWebEnginePage.NavigationType, is_main_frame: bool) -> bool:
        if not is_main_frame or self.is_own(url):
            return True
        open_external(url)
        return False

    def javaScriptAlert(self, _origin: QUrl, message: str) -> None:
        QMessageBox.information(self.parent(), APP_NAME, message)

    def javaScriptConfirm(self, origin: QUrl, message: str) -> bool:
        answer = QMessageBox.question(
            self.parent(),
            APP_NAME,
            message,
            QMessageBox.StandardButton.Ok | QMessageBox.StandardButton.Cancel,
            QMessageBox.StandardButton.Cancel,
        )
        return answer == QMessageBox.StandardButton.Ok


def open_external(url: QUrl) -> None:
    if url.scheme() in EXTERNAL_SCHEMES:
        QDesktopServices.openUrl(url)


class Window(QMainWindow):
    """One window on one address: the editor itself, or a PDF opened from it."""

    closed = Signal()

    def __init__(self, profile: QWebEngineProfile, home: QUrl, url: QUrl, icon: QIcon, is_main: bool) -> None:
        super().__init__()
        self._profile = profile
        self._home = home
        self._is_main = is_main
        self._closing = False
        self.children_open: list[Window] = []

        self.setWindowTitle(APP_NAME if is_main else f"{APP_NAME} PDF")
        self.setWindowIcon(icon)
        size = QSize(1440, 900) if is_main else QSize(900, 1000)
        self.resize(size.boundedTo(self.screen().availableSize() * 0.9))

        self.view = QWebEngineView(self)
        self.page = Page(profile, home, self.view)
        self.page.setBackgroundColor(QColor(NAVY))
        self.view.setPage(self.page)
        self.view.setContextMenuPolicy(Qt.ContextMenuPolicy.NoContextMenu)
        self.setCentralWidget(self.view)

        self.page.newWindowRequested.connect(self._open_new_window)
        self.page.windowCloseRequested.connect(self._finish_close)
        # A crashed page cannot answer a close request, so bring it back.
        self.page.renderProcessTerminated.connect(lambda *_: QTimer.singleShot(0, self.view.reload))
        self._add_shortcuts()
        self.view.setUrl(url)

    def _add_shortcuts(self) -> None:
        def on(keys: QKeySequence | QKeySequence.StandardKey | str, action) -> None:
            QShortcut(QKeySequence(keys), self).activated.connect(action)

        def zoom(step: float) -> None:
            self.view.setZoomFactor(min(3.0, max(0.5, self.view.zoomFactor() + step)))

        on("Ctrl++", lambda: zoom(0.1))
        on("Ctrl+=", lambda: zoom(0.1))
        on("Ctrl+-", lambda: zoom(-0.1))
        on("Ctrl+0", lambda: self.view.setZoomFactor(1.0))
        on("F11", lambda: self.setWindowState(self.windowState() ^ Qt.WindowState.WindowFullScreen))
        on("Ctrl+Q" if self._is_main else "Ctrl+W", self.close)

    def _open_new_window(self, request: QWebEngineNewWindowRequest) -> None:
        url = request.requestedUrl()
        if not self.page.is_own(url):
            open_external(url)
            return
        child = Window(self._profile, self._home, url, self.windowIcon(), is_main=False)
        child.setAttribute(Qt.WidgetAttribute.WA_DeleteOnClose)
        self.children_open.append(child)
        child.closed.connect(lambda: self.children_open.remove(child))
        child.show()

    def closeEvent(self, event: QCloseEvent) -> None:
        if not self._is_main or self._closing:
            event.accept()
            self.closed.emit()
            return
        # Save first. The page then asks about anything that could not be saved.
        event.ignore()
        self.page.runJavaScript('window.dispatchEvent(new Event("latexeditor:save"))')
        QTimer.singleShot(SAVE_ON_CLOSE_MS, lambda: self.page.triggerAction(QWebEnginePage.WebAction.RequestClose))

    def _finish_close(self) -> None:
        self._closing = True
        self.close()
        if self._is_main:
            QApplication.quit()


def _save_download(window: Window, request: QWebEngineDownloadRequest) -> None:
    folder = QStandardPaths.writableLocation(QStandardPaths.StandardLocation.DownloadLocation)
    target, _ = QFileDialog.getSaveFileName(window, "Save file", str(Path(folder) / request.downloadFileName()))
    if not target:
        request.cancel()
        return
    request.setDownloadDirectory(str(Path(target).parent))
    request.setDownloadFileName(Path(target).name)
    request.accept()


def _make_profile(app: QApplication, instance: str) -> QWebEngineProfile:
    data = Path(QStandardPaths.writableLocation(QStandardPaths.StandardLocation.AppLocalDataLocation))
    profile = QWebEngineProfile(instance, app)
    profile.setPersistentStoragePath(str(data / "window" / instance))
    # The UI comes from this computer, and a disk cache could show an old version after an update.
    profile.setHttpCacheType(QWebEngineProfile.HttpCacheType.MemoryHttpCache)
    settings = profile.settings()
    for attribute in (
        QWebEngineSettings.WebAttribute.JavascriptCanAccessClipboard,
        QWebEngineSettings.WebAttribute.JavascriptCanPaste,
        QWebEngineSettings.WebAttribute.PluginsEnabled,  # the built-in PDF viewer
        QWebEngineSettings.WebAttribute.PdfViewerEnabled,
    ):
        settings.setAttribute(attribute, True)
    return profile


def _raise_running_window(instance: str) -> bool:
    """Whether another window already has these projects open. If so, bring it forward."""
    client = QLocalSocket()
    client.connectToServer(instance)
    if not client.waitForConnected(300):
        return False
    client.disconnectFromServer()
    return True


def run(settings: Settings, port: int | None = None) -> int:
    if sys.platform == "win32":
        import ctypes

        # Otherwise the taskbar shows the window as Python, with Python's icon.
        ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID(APP_NAME)  # type: ignore[attr-defined]
    app = QApplication(sys.argv[:1])
    app.setApplicationName(APP_NAME)
    app.setDesktopFileName("latexeditor")  # ties the window to its menu entry and icon

    user_key = f"{Path.home()}|{settings.projects_root.resolve()}"
    instance = f"latexeditor-{hashlib.sha256(user_key.encode()).hexdigest()[:12]}"
    if _raise_running_window(instance):
        return 0

    icon = QIcon(str(settings.static_root / "bird.svg"))
    server = ServerThread(sock := bind_socket(port))
    if not server.start():
        QMessageBox.critical(None, APP_NAME, "LatexEditor could not start. Run it from a terminal to see why.")
        return 1

    home = QUrl(f"http://127.0.0.1:{sock.getsockname()[1]}/")
    profile = _make_profile(app, instance)
    window = Window(profile, home, home, icon, is_main=True)
    profile.downloadRequested.connect(lambda request: _save_download(window, request))

    store = QSettings(APP_NAME, instance)
    geometry = store.value("geometry")
    if isinstance(geometry, QByteArray):
        window.restoreGeometry(geometry)

    QLocalServer.removeServer(instance)  # left behind if the app was killed
    listener = QLocalServer(app)
    listener.setSocketOptions(QLocalServer.SocketOption.UserAccessOption)

    def come_forward() -> None:
        listener.nextPendingConnection().deleteLater()
        window.setWindowState(window.windowState() & ~Qt.WindowState.WindowMinimized)
        window.raise_()
        window.activateWindow()

    listener.newConnection.connect(come_forward)
    listener.listen(instance)

    # Python only sees Ctrl+C or a termination request when its own code runs, hence the timer.
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: window.close())
    ticker = QTimer(app)
    ticker.timeout.connect(lambda: None)
    ticker.start(300)

    window.show()
    code = app.exec()

    store.setValue("geometry", window.saveGeometry())
    store.sync()
    listener.close()
    # Qt crashes unless pages go before their profile, and both before the application.
    for item in (*window.children_open, window, profile):
        shiboken6.delete(item)
    server.stop()
    return code
