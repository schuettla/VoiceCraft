"""Mel spectrogram → ConvNeXt backbone → inverse STFT, as in Vocos / LavaSR.

Attribute names must stay as they are: they are the keys of the published
`enhancer_v2/pytorch_model.bin`, which is loaded with `strict=True`.
"""

from __future__ import annotations

import torch
import torchaudio
from torch import nn

SAMPLE_RATE = 48000      # what goes in and what comes out
N_FFT = 2048
HOP_LENGTH = 512
N_MELS = 80
DIM = 512
INTERMEDIATE_DIM = 1536
LAYERS = 8
# The published model builds its mel filters as if the audio were 44.1 kHz,
# although it is fed 48 kHz. The weights were trained that way, so keep it.
_MEL_RATE = 44100


class _MelFeatures(nn.Module):
    def __init__(self) -> None:
        super().__init__()
        self.mel_spec = torchaudio.transforms.MelSpectrogram(
            sample_rate=_MEL_RATE, n_fft=N_FFT, hop_length=HOP_LENGTH, n_mels=N_MELS,
            center=False, power=1, f_min=0, f_max=8000, norm="slaney", mel_scale="slaney",
        )

    def forward(self, audio: torch.Tensor) -> torch.Tensor:
        pad = (N_FFT - HOP_LENGTH) // 2
        audio = nn.functional.pad(audio, (pad, pad), mode="reflect")
        return torch.log(torch.clip(self.mel_spec(audio), min=1e-5))


class _ConvNeXtBlock(nn.Module):
    def __init__(self) -> None:
        super().__init__()
        self.dwconv = nn.Conv1d(DIM, DIM, kernel_size=7, padding=3, groups=DIM)
        self.norm = nn.LayerNorm(DIM, eps=1e-6)
        self.pwconv1 = nn.Linear(DIM, INTERMEDIATE_DIM)
        self.act = nn.GELU()
        self.pwconv2 = nn.Linear(INTERMEDIATE_DIM, DIM)
        self.gamma = nn.Parameter(torch.full((DIM,), 1 / LAYERS))

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        residual = x
        x = self.norm(self.dwconv(x).transpose(1, 2))
        x = self.gamma * self.pwconv2(self.act(self.pwconv1(x)))
        return residual + x.transpose(1, 2)


class _Backbone(nn.Module):
    def __init__(self) -> None:
        super().__init__()
        self.embed = nn.Conv1d(N_MELS, DIM, kernel_size=7, padding=3)
        self.norm = nn.LayerNorm(DIM, eps=1e-6)
        self.convnext = nn.ModuleList([_ConvNeXtBlock() for _ in range(LAYERS)])
        self.final_layer_norm = nn.LayerNorm(DIM, eps=1e-6)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        x = self.norm(self.embed(x).transpose(1, 2)).transpose(1, 2)
        for block in self.convnext:
            x = block(x)
        return self.final_layer_norm(x.transpose(1, 2))


class _InverseSTFT(nn.Module):
    """ISTFT with "same" padding, which `torch.istft` can't do."""

    def __init__(self) -> None:
        super().__init__()
        self.register_buffer("window", torch.hann_window(N_FFT))

    def forward(self, spec: torch.Tensor) -> torch.Tensor:
        frames = spec.shape[-1]
        pad = (N_FFT - HOP_LENGTH) // 2
        length = (frames - 1) * HOP_LENGTH + N_FFT

        def overlap_add(columns: torch.Tensor) -> torch.Tensor:
            summed = nn.functional.fold(
                columns, output_size=(1, length), kernel_size=(1, N_FFT), stride=(1, HOP_LENGTH)
            )
            return summed[:, 0, 0, pad:-pad]

        wave = torch.fft.irfft(spec, N_FFT, dim=1) * self.window[None, :, None]
        envelope = self.window.square().expand(1, frames, -1).transpose(1, 2)
        return overlap_add(wave) / overlap_add(envelope)


class _Head(nn.Module):
    def __init__(self) -> None:
        super().__init__()
        self.out = nn.Linear(DIM, N_FFT + 2)
        self.istft = _InverseSTFT()

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        magnitude, phase = self.out(x).transpose(1, 2).chunk(2, dim=1)
        magnitude = torch.clip(torch.exp(magnitude), max=1e3)
        return self.istft(magnitude * (torch.cos(phase) + 1j * torch.sin(phase)))


class BandwidthExtender(nn.Module):
    """`(batch, samples)` at 48 kHz in, the same audio with its highs filled in out.

    The output is `samples // HOP_LENGTH * HOP_LENGTH` long. One output frame
    depends on about 0.33 s of audio to either side, no more.
    """

    def __init__(self) -> None:
        super().__init__()
        self.feature_extractor = _MelFeatures()
        self.backbone = _Backbone()
        self.head = _Head()

    def forward(self, audio: torch.Tensor) -> torch.Tensor:
        return self.head(self.backbone(self.feature_extractor(audio)))
