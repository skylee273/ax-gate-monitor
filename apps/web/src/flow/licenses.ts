/**
 * 흐름 분석 탭이 쓰는 d3 계산 모듈의 라이선스 고지 (ADR-011).
 * d3-sankey · d3-array@2 · d3-shape@1 · d3-path@1은 BSD-3-Clause — 바이너리(축소 빌드) 배포에도 저작권 · 조건 · 면책 문구를 함께 둬야 한다.
 * 축소 빌드는 원본 주석을 지우므로 문구를 코드 값으로 두고 흐름 탭 아래 "오픈소스 고지"에 보인다 (목업 한 파일에도 함께 들어간다).
 * 나머지 d3 모듈(ISC)도 저작권 · 허가 문구를 함께 적는다. 목록은 licenses.test.ts가 설치된 패키지와 맞춰 본다.
 */
export interface Notice { name: string; version: string; license: 'BSD-3-Clause' | 'ISC'; copyright: string }

export const NOTICES: Notice[] = [
  { name: 'd3-sankey', version: '0.12.3', license: 'BSD-3-Clause', copyright: 'Copyright 2015, Mike Bostock' },
  { name: 'd3-array', version: '2.12.1', license: 'BSD-3-Clause', copyright: 'Copyright 2010-2020 Mike Bostock' },
  { name: 'd3-shape', version: '1.3.7', license: 'BSD-3-Clause', copyright: 'Copyright 2010-2015 Mike Bostock' },
  { name: 'd3-path', version: '1.0.9', license: 'BSD-3-Clause', copyright: 'Copyright 2015-2016 Mike Bostock' },
  { name: 'd3-force', version: '3.0.1', license: 'ISC', copyright: 'Copyright 2010-2026 Mike Bostock' },
  { name: 'd3-scale', version: '4.0.3', license: 'ISC', copyright: 'Copyright 2010-2026 Mike Bostock' },
  { name: 'd3-array', version: '3.2.5', license: 'ISC', copyright: 'Copyright 2010-2026 Mike Bostock' },
  { name: 'd3-dispatch', version: '3.0.2', license: 'ISC', copyright: 'Copyright 2010-2026 Mike Bostock' },
  { name: 'd3-quadtree', version: '3.0.2', license: 'ISC', copyright: 'Copyright 2010-2026 Mike Bostock' },
  { name: 'd3-timer', version: '3.0.2', license: 'ISC', copyright: 'Copyright 2010-2026 Mike Bostock' },
  { name: 'd3-interpolate', version: '3.0.2', license: 'ISC', copyright: 'Copyright 2010-2026 Mike Bostock' },
  { name: 'd3-color', version: '3.1.1', license: 'ISC', copyright: 'Copyright 2010-2026 Mike Bostock' },
  { name: 'd3-format', version: '3.1.3', license: 'ISC', copyright: 'Copyright 2010-2026 Mike Bostock' },
  { name: 'd3-time', version: '3.1.1', license: 'ISC', copyright: 'Copyright 2010-2026 Mike Bostock' },
  { name: 'd3-time-format', version: '4.1.1', license: 'ISC', copyright: 'Copyright 2010-2026 Mike Bostock' },
  { name: 'internmap', version: '2.0.3', license: 'ISC', copyright: 'Copyright 2021 Mike Bostock' },
  { name: 'internmap', version: '1.0.1', license: 'ISC', copyright: 'Copyright 2021 Mike Bostock' },
];

/** BSD-3-Clause 본문 (d3-sankey LICENSE의 저작권 줄 다음, "All rights reserved." 포함) */
export const BSD3_TEXT = 'All rights reserved.\n\nRedistribution and use in source and binary forms, with or without modification,\nare permitted provided that the following conditions are met:\n\n* Redistributions of source code must retain the above copyright notice, this\n  list of conditions and the following disclaimer.\n\n* Redistributions in binary form must reproduce the above copyright notice,\n  this list of conditions and the following disclaimer in the documentation\n  and/or other materials provided with the distribution.\n\n* Neither the name of the author nor the names of contributors may be used to\n  endorse or promote products derived from this software without specific prior\n  written permission.\n\nTHIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND\nANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED\nWARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE\nDISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE LIABLE FOR\nANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES\n(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;\nLOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON\nANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT\n(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS\nSOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.';

/** ISC 본문 (d3-force LICENSE의 저작권 줄 다음) */
export const ISC_TEXT = 'Permission to use, copy, modify, and/or distribute this software for any purpose\nwith or without fee is hereby granted, provided that the above copyright notice\nand this permission notice appear in all copies.\n\nTHE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH\nREGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND\nFITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,\nINDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS\nOF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER\nTORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF\nTHIS SOFTWARE.';
