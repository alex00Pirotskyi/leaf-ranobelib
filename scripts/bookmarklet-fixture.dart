// Runs the production Dart builder so Node can compile the exact bookmarklet
// users copy, including comments, Cyrillic text, and a personalized job.
import 'dart:convert';
import 'dart:io';

import '../flutter_app/lib/core/bookmarklet.dart';
import '../flutter_app/lib/core/chapter_url_plan.dart';

void verifyChapterLimit() {
  const first = 'https://reader.example/chapter/1';
  final plan = ChapterUrlPlan.parse(first, 'https://reader.example/chapter/500');
  if (!plan.inferred || plan.urls.length != 500) {
    throw StateError('500-chapter plan must be accepted.');
  }
  try {
    ChapterUrlPlan.parse(first, 'https://reader.example/chapter/501');
  } on FormatException {
    return;
  }
  throw StateError('501-chapter plan must be rejected.');
}

void main() {
  verifyChapterLimit();
  final source = File.fromUri(Platform.script.resolve(
    '../flutter_app/web/leaf-capture.js')).readAsStringSync();
  final job = jsonEncode({
    'token': 'bookmarklet-regression',
    'title': 'Книга "и" главы — Leaf',
    'start': 'https://reader.example/chapter/one',
    'end': 'https://reader.example/chapter/three',
    'urls': <String>[],
    'max': 500,
    'resumeFrom': 0,
  });
  stdout.write(jsonEncode({
    'generic': captureBookmarklet(source),
    'personalized': captureBookmarklet(source, jobJson: job),
  }));
}
