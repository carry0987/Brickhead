# Changelog

## [2.0.1](https://github.com/carry0987/Brickhead/compare/v2.0.0...v2.0.1) (2026-11-28)


### Bug Fixes

* **docs:** update README for PixiJS v8 engine and lobby resolution settings ([7f32141](https://github.com/carry0987/Brickhead/commit/7f321411c666ef0d4cd0f6ced5d8950b821dfc01))


### Performance Improvements

* **renderer:** eliminate battle entry black screen with persistent pre-warming ([b7e48ea](https://github.com/carry0987/Brickhead/commit/b7e48ea6a5e55e8644da554efe32ec33f27f292d))

## [2.0.0](https://github.com/carry0987/Brickhead/compare/v1.4.4...v2.0.0) (2026-11-28)


### ⚠ BREAKING CHANGES

* **renderer:** The battle viewport now requires a WebGPU or WebGL2 capable browser via PixiJS v8 and removes the legacy Canvas 2D battle renderer.

### Features

* **renderer:** migrate battle engine to PixiJS v8 with 4K resolution ([#23](https://github.com/carry0987/Brickhead/issues/23)) ([db4fe5e](https://github.com/carry0987/Brickhead/commit/db4fe5ea2e275a31fa774d7bd93fb794c80f1b1e))

## [1.4.4](https://github.com/carry0987/Brickhead/compare/v1.4.3...v1.4.4) (2026-11-28)


### Bug Fixes

* **rendering:** prevent vertical and diagonal railgun beam segmentation ([5e78e24](https://github.com/carry0987/Brickhead/commit/5e78e244d196e65d0852470af195268f00132ab9))

## [1.4.3](https://github.com/carry0987/Brickhead/compare/v1.4.2...v1.4.3) (2026-11-28)


### Bug Fixes

* **engine:** harden spatial grid, flow-field lookup, and equipment baking ([fe1b1e8](https://github.com/carry0987/Brickhead/commit/fe1b1e87fecf71288cc1e086f263a6f8c8ce19b5))


### Performance Improvements

* **engine:** optimize mine/wall rendering, flow-field grid, and enemy collision ([f4f4cd8](https://github.com/carry0987/Brickhead/commit/f4f4cd84240b8dfc86ac5517e481af479b957df4))

## [1.4.2](https://github.com/carry0987/Brickhead/compare/v1.4.1...v1.4.2) (2026-11-28)


### Reverts

* **rendering:** eliminate railgun beam gaps when turning ([a6696a8](https://github.com/carry0987/Brickhead/commit/a6696a820234df2818c7c5bab1756a5e588ef6a4))

## [1.4.1](https://github.com/carry0987/Brickhead/compare/v1.4.0...v1.4.1) (2026-11-28)


### Bug Fixes

* **rendering:** eliminate railgun beam gaps when turning ([fc44f18](https://github.com/carry0987/Brickhead/commit/fc44f1807a0a9f573fd78455edd3712c07e32aff))

## [1.4.0](https://github.com/carry0987/Brickhead/compare/v1.3.1...v1.4.0) (2026-11-02)


### Features

* **input:** add gamepad controls ([#16](https://github.com/carry0987/Brickhead/issues/16)) ([3e5a841](https://github.com/carry0987/Brickhead/commit/3e5a841fb9e7bf72f7f20c1a87f31118583fd938))
* **revive:** add cooperative rescue effects ([#14](https://github.com/carry0987/Brickhead/issues/14)) ([9fa2929](https://github.com/carry0987/Brickhead/commit/9fa29292b41c9cc53edab07e91fc57b80e3f08d3))

## [1.3.1](https://github.com/carry0987/Brickhead/compare/v1.3.0...v1.3.1) (2026-10-31)


### Bug Fixes

* **rendering:** correct railgun beam depth and add CI ([#12](https://github.com/carry0987/Brickhead/issues/12)) ([c36cfdc](https://github.com/carry0987/Brickhead/commit/c36cfdca060d379272b995936df15d796786e104))

## [1.3.0](https://github.com/carry0987/Brickhead/compare/v1.2.0...v1.3.0) (2026-10-26)


### Features

* **battle:** add fullscreen workspace mode ([#10](https://github.com/carry0987/Brickhead/issues/10)) ([4a9a7ec](https://github.com/carry0987/Brickhead/commit/4a9a7ecac2b00cbcaf0ba05496304f96d13d0ff1))

## [1.2.0](https://github.com/carry0987/Brickhead/compare/v1.1.1...v1.2.0) (2026-10-24)


### Features

* **homepage:** highlight gameplay loop ([#8](https://github.com/carry0987/Brickhead/issues/8)) ([796def9](https://github.com/carry0987/Brickhead/commit/796def954e94c30722617aaae11207bb88da43d3))

## [1.1.1](https://github.com/carry0987/Brickhead/compare/v1.1.0...v1.1.1) (2026-10-24)


### Bug Fixes

* **ai:** block zombie paths through barrels ([#4](https://github.com/carry0987/Brickhead/issues/4)) ([7ab6631](https://github.com/carry0987/Brickhead/commit/7ab663102c4c93a2b03acdef71ff0f43d5d65d5e))
* **ai:** hold partner when path is unreachable ([#7](https://github.com/carry0987/Brickhead/issues/7)) ([deb58de](https://github.com/carry0987/Brickhead/commit/deb58ded7c1505e3b81e8bb6d785d3adf7b99114))

## [1.1.0](https://github.com/carry0987/Brickhead/compare/v1.0.0...v1.1.0) (2026-10-24)


### Features

* **gameplay:** centralize controls and add wave intermissions ([#2](https://github.com/carry0987/Brickhead/issues/2)) ([9246f5a](https://github.com/carry0987/Brickhead/commit/9246f5a2cfa323ae5347cbeeeaae0d5b2e61ab9f))

## 1.0.0 (2026-10-24)


### Features

* initial release ([2b4072c](https://github.com/carry0987/Brickhead/commit/2b4072c7d4f10cddaf0390d03c8c80b166b7a1c2))
