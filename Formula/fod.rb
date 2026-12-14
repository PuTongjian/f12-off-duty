# frozen_string_literal: true

# F12 Off Duty native messaging host.
class Fod < Formula
  desc "F12 Off Duty native messaging host"
  homepage "https://github.com/PuTongjian/f12-off-duty"

  arch = Hardware::CPU.arm? ? "arm64" : "x64"
  checksum = if Hardware::CPU.arm?
    "6090602e19931a7d7717b387f0a94dde02b0b243c3018ac9dbe24753cb67fd9b"
  else
    "0b2c1caad8afa86f475a65ee2c60c9e8d192ec959b1c168e94d35caf9f472e72"
  end
  url "https://github.com/PuTongjian/f12-off-duty/releases/download/v0.1.0/fod-darwin-#{arch}.tar.gz"
  version "0.1.0"
  sha256 checksum

  def install
    bin.install Dir["fod-darwin-*"].first => "fod"
  end

  test do
    assert_match "Chrome registration:", shell_output("#{bin}/fod doctor 2>&1", 1)
  end
end
