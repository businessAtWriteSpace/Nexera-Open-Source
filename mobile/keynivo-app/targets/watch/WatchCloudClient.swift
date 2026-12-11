import Foundation

enum WatchCloudClient {
    enum Result {
        case vault(WatchCloudVault)
        case rejected
    }

    private static let maximumResponseBytes = 2_000_000
    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.urlCache = nil
        configuration.httpShouldSetCookies = false
        configuration.timeoutIntervalForRequest = 6
        configuration.timeoutIntervalForResource = 8
        return URLSession(configuration: configuration, delegate: NoRedirects(), delegateQueue: nil)
    }()

    static func fetch(_ credential: WatchCloudCredential) async throws -> Result {
        guard let url = credential.url else { throw URLError(.badURL) }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("Bearer \(credential.accessToken)", forHTTPHeaderField: "Authorization")

        let (stream, response) = try await session.bytes(for: request)
        defer { stream.task.cancel() }
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        if http.statusCode == 401 { return .rejected }
        guard http.statusCode == 200, http.expectedContentLength <= Int64(maximumResponseBytes) else {
            throw URLError(.badServerResponse)
        }
        var body = Data()
        for try await byte in stream {
            guard body.count < maximumResponseBytes else { throw URLError(.dataLengthExceedsMaximum) }
            body.append(byte)
        }
        let vault = try JSONDecoder().decode(WatchCloudVault.self, from: body)
        guard vault.isValid else { throw URLError(.cannotParseResponse) }
        return .vault(vault)
    }

    private final class NoRedirects: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask,
                        willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                        completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }
}
