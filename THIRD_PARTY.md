# Third-party work

| What | Licence | Used for |
|---|---|---|
| [FluidAudio](https://github.com/FluidInference/FluidAudio) 0.18.8 | Apache-2.0 | Speech recognition, in `vendor/` with one patch. Its own third-party licences are in `ThirdPartyLicenses/` |
| [OpenWhispr](https://github.com/OpenWhispr/openwhispr) | MIT | Clipboard hand-over, typing in Chromium and key lookup, adapted in `Inserter.swift` |
| [Robj1925/open-flow](https://github.com/Robj1925/open-flow) | MIT | Ideas: pinned ad-hoc signature, live words |
| [Fraank98/open-flow](https://github.com/Fraank98/open-flow) | MIT | Ideas: time limit on clipboard reads, pausing music |
| [shadcn/ui](https://ui.shadcn.com) | MIT | Interface components |
| [tweakcn](https://github.com/jnsahaj/tweakcn) | Apache-2.0 | Themes in `app/themes` |
| [Inter](https://github.com/rsms/inter), [Manrope](https://github.com/googlefonts/manrope) | OFL-1.1 | Fonts, bundled through Fontsource |

Speech models. They are not in this repository; everyone downloads their own copy.

| What | Licence | Used for |
|---|---|---|
| [Ribbon 1](https://huggingface.co/OpenWhispr/ribbon-1) | AGPL-3.0 | Speech recognition. Check its terms before you share an app that contains it |
| [Parakeet Ultra](https://huggingface.co/moondream/parakeet-ultra) | CC BY 4.0 | Speech recognition |
| [Nemotron 3 Diarization](https://huggingface.co/nvidia/Nemotron-3-Diarization) | openmdw-1.1 | Tells speakers apart in meetings |

## OpenWhispr licence

MIT License

Copyright (c) 2024 OpenWhispr Team

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## shadcn/ui licence

MIT License, Copyright (c) 2023 shadcn. The permission and warranty text is the same as above.
