# Mobile SDK via Iframe (No Native SDK Required)

This guide shows how developers can use VoxForm on mobile apps without a dedicated mobile SDK by embedding the hosted web experience in an iframe/WebView.

## Approach

- Host form endpoints on HTTPS.
- Use form URLs such as:
  - /fill?form_id=<id>
  - /embed?form=<name>
- Wrap the URL inside native WebView components.

## Android Example (WebView)

```kotlin
webView.settings.javaScriptEnabled = true
webView.settings.domStorageEnabled = true
webView.loadUrl("https://your-domain.com/fill?form_id=123")
```

## iOS Example (WKWebView)

```swift
let webView = WKWebView(frame: .zero)
let url = URL(string: "https://your-domain.com/fill?form_id=123")!
webView.load(URLRequest(url: url))
```

## Flutter Example

```dart
WebViewController controller = WebViewController()
  ..setJavaScriptMode(JavaScriptMode.unrestricted)
  ..loadRequest(Uri.parse('https://your-domain.com/fill?form_id=123'));
```

## React Native Example

```tsx
<WebView source={{ uri: 'https://your-domain.com/fill?form_id=123' }} javaScriptEnabled domStorageEnabled />
```

## Recommended Integration Notes

- Keep auth token flow consistent between app and web session.
- Use postMessage bridge for native events if needed.
- Keep the form responsive for small screens.
- Use HTTPS only and restrict embedding origins on server side if required.
- Ambient noise handling is best-effort via browser/WebView capture constraints; model-based denoise is not enabled by default.
