#!/bin/bash
cd "$(dirname "$0")/.." && /System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc tests/core_test.js
