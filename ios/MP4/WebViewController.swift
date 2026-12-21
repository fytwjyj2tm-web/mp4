import UIKit
import WebKit

/// The whole app is the live website. Pushing to GitHub updates the site,
/// and this app picks up the change the next time it loads, with no rebuild.
enum AppConfig {
    static let siteURL = URL(string: "https://fytwjyj2tm-web.github.io/mp4/")!
    /// Pages from these hosts open inside the app; every other link opens
    /// in Safari or in its own app (Netflix, YouTube and so on).
    static let appHosts: Set<String> = ["fytwjyj2tm-web.github.io"]
}

final class WebViewController: UIViewController {
    private var webView: WKWebView!
    private let refresh = UIRefreshControl()
    private let offlineView = OfflineView()

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black

        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()            // keeps your library, ratings and downloads
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.allowsPictureInPictureMediaPlayback = true
        config.limitsNavigationsToAppBoundDomains = true // turns on the site's offline cache (service worker)
        if #available(iOS 16.4, *) { config.preferences.isElementFullscreenEnabled = true }

        webView = WKWebView(frame: view.bounds, configuration: config)
        webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        webView.isOpaque = false
        webView.backgroundColor = .black
        webView.scrollView.backgroundColor = .black
        webView.scrollView.contentInsetAdjustmentBehavior = .never // the site handles the notch itself
        webView.allowsBackForwardNavigationGestures = true
        webView.navigationDelegate = self
        webView.uiDelegate = self
        if #available(iOS 16.4, *) { webView.isInspectable = true } // Safari > Develop, for debugging

        refresh.tintColor = .lightGray
        refresh.addTarget(self, action: #selector(reloadFromSite), for: .valueChanged)
        webView.scrollView.refreshControl = refresh

        view.addSubview(webView)
        offlineView.frame = view.bounds
        offlineView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        offlineView.isHidden = true
        offlineView.onRetry = { [weak self] in self?.load() }
        view.addSubview(offlineView)

        load()
        // When you come back to the app after a while, check the site for updates.
        NotificationCenter.default.addObserver(self, selector: #selector(cameToForeground),
                                               name: UIApplication.willEnterForegroundNotification, object: nil)
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    private var lastLoad = Date()
    private func load() {
        offlineView.isHidden = true
        lastLoad = Date()
        webView.load(URLRequest(url: AppConfig.siteURL, cachePolicy: .reloadRevalidatingCacheData))
    }

    @objc private func reloadFromSite() {
        if webView.url == nil { load() } else { webView.reloadFromOrigin() }
    }

    @objc private func cameToForeground() {
        // Don't interrupt anything: only refresh after 6 hours away, on the home screen of the app.
        guard Date().timeIntervalSince(lastLoad) > 6 * 3600 else { return }
        webView.evaluateJavaScript("document.querySelector('#player')?.hidden !== false && document.querySelector('#sheet')?.hidden !== false") { [weak self] result, _ in
            if (result as? Bool) == true { self?.lastLoad = Date(); self?.webView.reload() }
        }
    }

    private func isAppURL(_ url: URL) -> Bool {
        guard let host = url.host else { return url.scheme == "blob" || url.scheme == "about" || url.scheme == "data" }
        return AppConfig.appHosts.contains(host)
    }
}

// MARK: - Navigation

extension WebViewController: WKNavigationDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 preferences: WKWebpagePreferences,
                 decisionHandler: @escaping (WKNavigationActionPolicy, WKWebpagePreferences) -> Void) {
        if action.shouldPerformDownload { decisionHandler(.download, preferences); return }
        guard let url = action.request.url else { decisionHandler(.cancel, preferences); return }
        if action.targetFrame?.isMainFrame == false || isAppURL(url) {
            decisionHandler(.allow, preferences)
        } else {
            // Streaming app shortcuts and other links: hand them to iOS, which opens
            // the matching app if it's installed, otherwise Safari.
            UIApplication.shared.open(url)
            decisionHandler(.cancel, preferences)
        }
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        refresh.endRefreshing()
        offlineView.isHidden = true
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        refresh.endRefreshing()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        refresh.endRefreshing()
        let code = (error as NSError).code
        if code == NSURLErrorCancelled { return }
        // Nothing cached yet and no connection: show a friendly retry screen.
        if webView.url == nil || webView.url?.absoluteString == "about:blank" { offlineView.isHidden = false }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }
}

// MARK: - Links that open new windows, and JavaScript dialogs

extension WebViewController: WKUIDelegate {
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        // target="_blank" links (the app shortcut tiles).
        if let url = action.request.url {
            if isAppURL(url) { webView.load(action.request) } else { UIApplication.shared.open(url) }
        }
        return nil
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "OK", style: .destructive) { _ in completionHandler(true) })
        present(alert, animated: true)
    }
}

// MARK: - Downloads (the Backup export in Settings)

extension WebViewController: WKDownloadDelegate {
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(suggestedFilename)
        try? FileManager.default.removeItem(at: url)
        pendingDownloads[ObjectIdentifier(download)] = url
        completionHandler(url)
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let url = pendingDownloads.removeValue(forKey: ObjectIdentifier(download)) else { return }
        let share = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        share.popoverPresentationController?.sourceView = view
        share.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
        present(share, animated: true)
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        pendingDownloads.removeValue(forKey: ObjectIdentifier(download))
    }
}

private var pendingDownloads: [ObjectIdentifier: URL] = [:]

// MARK: - Offline screen (only shown if the site has never loaded on this phone)

final class OfflineView: UIView {
    var onRetry: (() -> Void)?

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .black
        let title = UILabel()
        title.text = "MP4"
        title.font = .systemFont(ofSize: 34, weight: .heavy)
        title.textColor = UIColor(red: 0.91, green: 0.28, blue: 0.23, alpha: 1)
        let body = UILabel()
        body.text = "Can't reach the app right now.\nConnect to the internet once, and it'll work offline after that."
        body.numberOfLines = 0
        body.textAlignment = .center
        body.textColor = .lightGray
        var cfg = UIButton.Configuration.filled()
        cfg.title = "Try again"
        cfg.baseBackgroundColor = .white
        cfg.baseForegroundColor = .black
        cfg.cornerStyle = .medium
        let button = UIButton(configuration: cfg, primaryAction: UIAction { [weak self] _ in self?.onRetry?() })
        let stack = UIStackView(arrangedSubviews: [title, body, button])
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 16
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerXAnchor.constraint(equalTo: centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: centerYAnchor),
            stack.leadingAnchor.constraint(greaterThanOrEqualTo: leadingAnchor, constant: 32),
        ])
    }

    required init?(coder: NSCoder) { fatalError() }
}
