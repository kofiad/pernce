# Local Expo module (issue #35): what react-native-cloud-storage doesn't
# expose for iCloud backups. See ../index.ts.
Pod::Spec.new do |s|
  s.name           = 'PernceICloud'
  s.version        = '1.0.0'
  s.summary        = 'iCloud upload state and device-backup exclusion for Pernce'
  s.description    = s.summary
  s.license        = 'AGPL-3.0-only'
  s.author         = 'Pernce'
  s.homepage       = 'https://pernce.com'
  s.platforms      = { :ios => '15.1' }
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }

  s.source_files = "**/*.{h,m,swift}"
end
