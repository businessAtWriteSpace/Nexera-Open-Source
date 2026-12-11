Pod::Spec.new do |s|
  s.name = 'KeynivoWatch'
  s.version = '1.0.0'
  s.summary = 'Keynivo encrypted Apple Watch vault sync'
  s.homepage = 'https://example.invalid/keynivo'
  s.license = { :type => 'Apache-2.0' }
  s.author = 'Keynivo contributors'
  s.source = { :git => 'https://example.invalid/keynivo.git' }
  s.platform = :ios, '16.4'
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'CryptoKit', 'Security', 'WatchConnectivity'
  s.source_files = '*.swift'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
