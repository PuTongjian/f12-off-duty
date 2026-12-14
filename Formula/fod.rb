# frozen_string_literal: true

# F12 Off Duty native messaging host.
class Fod < Formula
  desc "F12 Off Duty native messaging host"
  homepage "https://github.com/PuTongjian/f12-off-duty"

  arch = Hardware::CPU.arm? ? "arm64" : "x64"
  checksum = if Hardware::CPU.arm?
    "a9efc66992225cb98e25f10c44b36e2b02d6a15174cafe1f4364d0e33aed9f8a"
  else
    "3da44c35025c806d27c3c34b8644fcb70addbd5108ea2882fb5e6e73ad28d143"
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
