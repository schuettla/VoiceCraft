"""The bandwidth-extension network of LavaSR v2, copied in rather than installed.

Sources (see the licence files beside this one):
  * LavaSR, https://github.com/ysharma3501/LavaSR at commit 33ac0408, Apache 2.0.
  * Vocos (the `matcha` fork LavaSR depends on),
    https://github.com/langtech-bsc/vocos at commit 451e522f, MIT.

Changed from upstream: only the layers LavaSR's inference uses are kept, merged
into `network.py`, with the values of its `config.yaml` written into the code.
The optional denoiser and LavaSR's own loading and merging helpers are left out
(`services/enhance_service.py` does that part).

Why copied: the upstream package needs a Git dependency, which the app's
installer can't fetch, and would pull in packages nothing here uses.
"""

from vendor.lavasr.network import HOP_LENGTH, SAMPLE_RATE, BandwidthExtender

__all__ = ["HOP_LENGTH", "SAMPLE_RATE", "BandwidthExtender"]
