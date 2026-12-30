export async function loadLesson(rules) {
  const response = await fetch('/api/mahjong/lesson?' + new URLSearchParams(rules));
  if (!response.ok) throw new Error('Lesson unavailable');
  return response.json();
}
