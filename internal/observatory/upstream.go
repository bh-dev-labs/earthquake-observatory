package observatory

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"math/rand/v2"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"
)

// ErrInvalid marks a request the caller formed badly, as opposed to an
// upstream or storage failure; handlers map it to HTTP 400 rather than 502.
var ErrInvalid = errors.New("invalid request")

// ErrBusy marks a request refused because the single historical-search slot
// is taken; handlers map it to HTTP 429 so a client can tell "retry shortly"
// from an upstream failure.
var ErrBusy = errors.New("busy")

type responseCache struct {
	body           []byte
	etag, modified string
	fetched        time.Time
}

type Service struct {
	Store     *Store
	Client    *http.Client
	mu        sync.Mutex // guards feeds
	feeds     map[string]*sync.Mutex
	slots     chan struct{}
	network   chan struct{}
	cacheMu   sync.Mutex
	responses map[string]responseCache
	jobsMu    sync.Mutex
	jobs      map[string]*historyJob
}

func NewService(s *Store) *Service {
	return &Service{Store: s, slots: make(chan struct{}, 1), network: make(chan struct{}, 4), responses: make(map[string]responseCache), Client: &http.Client{Timeout: 30 * time.Second, CheckRedirect: func(r *http.Request, via []*http.Request) error {
		if r.URL.Scheme != "https" || r.URL.Host != "earthquake.usgs.gov" || len(via) > 3 {
			return fmt.Errorf("redirect rejected")
		}
		return nil
	}}}
}

// feedLock returns the lock for one feed URL. Refreshes of the same feed are
// serialised so concurrent callers share one upstream request, while a slow
// all_month refresh no longer blocks a switch to another period or level. At
// most twenty feeds exist, so the map is bounded.
func (s *Service) feedLock(query string) *sync.Mutex {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.feeds == nil {
		s.feeds = make(map[string]*sync.Mutex)
	}
	lock := s.feeds[query]
	if lock == nil {
		lock = new(sync.Mutex)
		s.feeds[query] = lock
	}
	return lock
}
func (s *Service) Fetch(ctx context.Context, u string) ([]byte, error) {
	parsed, err := url.Parse(u)
	if err != nil || parsed.Scheme != "https" || parsed.Host != "earthquake.usgs.gov" {
		return nil, fmt.Errorf("invalid upstream")
	}
	select {
	case s.network <- struct{}{}:
		defer func() { <-s.network }()
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	s.cacheMu.Lock()
	cached, hasCached := s.responses[u]
	s.cacheMu.Unlock()
	if hasCached && strings.Contains(u, "/detail/") && time.Since(cached.fetched) < 5*time.Minute {
		return cached.body, nil
	}
	var last error
	for attempt := 0; attempt < 3; attempt++ {
		s.updateProgress(ctx, func(progress *Progress) { progress.Requests++ })
		req, err := http.NewRequestWithContext(ctx, "GET", u, nil)
		if err != nil {
			return nil, err
		}
		if hasCached {
			if cached.etag != "" {
				req.Header.Set("If-None-Match", cached.etag)
			}
			if cached.modified != "" {
				req.Header.Set("If-Modified-Since", cached.modified)
			}
		}
		req.Header.Set("User-Agent", "EarthquakeObservatory/0.1 (local educational application)")
		res, err := s.Client.Do(req)
		if err == nil {
			b, readErr := readBody(res)
			res.Body.Close()
			if res.StatusCode == 304 && hasCached {
				cached.fetched = time.Now()
				s.cacheMu.Lock()
				s.responses[u] = cached
				s.cacheMu.Unlock()
				return cached.body, nil
			}
			if res.StatusCode == 204 {
				return []byte(`{"type":"FeatureCollection","features":[]}`), nil
			}
			if res.StatusCode == 200 {
				if readErr != nil {
					return nil, readErr
				}
				if len(b) > 32<<20 {
					return nil, fmt.Errorf("response exceeds 32 MiB")
				}
				// Catalog queries and counts carry unique parameters and are
				// never revalidated, so caching them only evicts detail and
				// feed entries that do benefit from a 304.
				if json.Valid(b) && !strings.Contains(parsed.Path, "/fdsnws/") {
					s.cacheMu.Lock()
					if len(s.responses) >= 32 {
						// Evict the least recently fetched entry rather than an
						// arbitrary one, so a busy detail view keeps its cache.
						oldest, found := "", time.Time{}
						for key, entry := range s.responses {
							if found.IsZero() || entry.fetched.Before(found) {
								oldest, found = key, entry.fetched
							}
						}
						delete(s.responses, oldest)
					}
					s.responses[u] = responseCache{b, res.Header.Get("ETag"), res.Header.Get("Last-Modified"), time.Now()}
					s.cacheMu.Unlock()
				}
				return b, nil
			}
			last = fmt.Errorf("USGS returned HTTP %d", res.StatusCode)
			if res.StatusCode != 429 && res.StatusCode < 500 {
				return nil, last
			}
		} else {
			last = err
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(time.Duration(500*(1<<attempt)+rand.IntN(250)) * time.Millisecond):
		}
	}
	return nil, last
}

// readBody reads at most 32 MiB plus one byte (so overflow is detectable),
// pre-sizing from Content-Length to avoid io.ReadAll's doubling copies on the
// multi-megabyte feeds.
func readBody(res *http.Response) ([]byte, error) {
	const limit = 32<<20 + 1
	var buf bytes.Buffer
	if res.ContentLength > 0 && res.ContentLength <= limit {
		buf.Grow(int(res.ContentLength))
	}
	_, err := buf.ReadFrom(io.LimitReader(res.Body, limit))
	return buf.Bytes(), err
}

// USGS publishes each summary period at five magnitude thresholds. "all" is
// the default and by far the largest; the month feed shrinks from roughly 8 MiB
// to a few hundred KiB at 4.5, which is the difference the globe view feels.
func ValidLevel(level string) bool {
	switch level {
	case "all", "1.0", "2.5", "4.5", "significant":
		return true
	}
	return false
}
func (s *Service) Recent(ctx context.Context, period, level string) (Dataset, error) {
	if period != "hour" && period != "day" && period != "week" && period != "month" {
		return Dataset{}, fmt.Errorf("%w: period must be hour, day, week or month", ErrInvalid)
	}
	if level == "" {
		level = "all"
	}
	if !ValidLevel(level) {
		return Dataset{}, fmt.Errorf("%w: level must be all, 1.0, 2.5, 4.5 or significant", ErrInvalid)
	}
	query := "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/" + level + "_" + period + ".geojson"
	lock := s.feedLock(query)
	lock.Lock()
	defer lock.Unlock()
	old, oldErr := s.Store.Latest(query)
	t, _ := time.Parse(time.RFC3339Nano, old.Fetched)
	if oldErr == nil && time.Since(t) < 60*time.Second {
		return old, nil
	}
	raw, err := s.Fetch(ctx, query)
	if err == nil {
		var d Dataset
		d, err = s.Store.Save(query, raw)
		if err == nil {
			return d, nil
		}
	}
	if oldErr == nil {
		old.Stale = true
		old.Error = err.Error()
		return old, nil
	}
	return Dataset{}, err
}

// Shared by History and Count so the estimate always covers exactly the
// interval the retrieval would accept.
func checkInterval(start, end time.Time, min float64) error {
	if end.Sub(start) < time.Millisecond || start.Nanosecond()%int(time.Millisecond) != 0 || end.Nanosecond()%int(time.Millisecond) != 0 || end.Sub(start) > 31*24*time.Hour || end.After(time.Now().Add(time.Minute)) || min < -2 || min > 10 || math.IsNaN(min) || math.IsInf(min, 0) {
		return fmt.Errorf("%w: use a past UTC interval of 1 millisecond to 31 days and magnitude -2 to 10", ErrInvalid)
	}
	return nil
}

// fdsnParams describes the half-open interval [a,b) to the catalog service,
// whose endtime is inclusive at millisecond resolution. Count and History
// must agree on this translation for the estimate to describe the retrieval.
func fdsnParams(a, b time.Time, min float64) url.Values {
	return url.Values{"format": {"geojson"}, "starttime": {a.Format("2006-01-02T15:04:05.000Z")}, "endtime": {b.Add(-time.Millisecond).Format("2006-01-02T15:04:05.000Z")}, "minmagnitude": {fmt.Sprint(min)}, "eventtype": {"earthquake"}}
}

const historyBudget = 50000

// Count asks USGS how large a historical query is. History calls it before
// spending its 64-request partition budget; it is also exposed directly.
func (s *Service) Count(ctx context.Context, start, end time.Time, min float64) (int, error) {
	start, end = start.UTC(), end.UTC()
	if err := checkInterval(start, end, min); err != nil {
		return 0, err
	}
	raw, err := s.Fetch(ctx, "https://earthquake.usgs.gov/fdsnws/event/1/count?"+fdsnParams(start, end, min).Encode())
	if err != nil {
		return 0, err
	}
	var v struct {
		Count *int `json:"count"`
	}
	if err := json.Unmarshal(raw, &v); err != nil || v.Count == nil || *v.Count < 0 {
		return 0, fmt.Errorf("invalid USGS count response")
	}
	return *v.Count, nil
}

func (s *Service) History(ctx context.Context, start, end time.Time, min float64) (Dataset, error) {
	start, end = start.UTC(), end.UTC()
	select {
	case s.slots <- struct{}{}:
		defer func() { <-s.slots }()
	default:
		return Dataset{}, fmt.Errorf("%w: another historical search is running; try again shortly", ErrBusy)
	}
	if err := checkInterval(start, end, min); err != nil {
		return Dataset{}, err
	}
	// One cheap request settles whether the query can fit before any
	// partitioning starts. The estimate is advisory: if USGS cannot count,
	// the partition and event budgets below still bound the retrieval, and a
	// short deadline keeps an outage from doubling the wait for its error.
	{
		countCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
		expected, err := s.Count(countCtx, start, end, min)
		cancel()
		if ctxErr := ctx.Err(); ctxErr != nil {
			return Dataset{}, ctxErr
		}
		if err == nil {
			if expected > historyBudget {
				return Dataset{}, fmt.Errorf("%w: %d events exceed the %d-event budget; narrow the interval or raise the minimum magnitude", ErrInvalid, expected, historyBudget)
			}
			s.updateProgress(ctx, func(progress *Progress) { progress.Expected = expected })
		}
	}
	query := fmt.Sprintf("USGS catalog [%s,%s) magnitude >= %g", start.Format(time.RFC3339Nano), end.Format(time.RFC3339Nano), min)
	all := map[string]Feature{}
	calls := 0
	var part func(time.Time, time.Time) error
	part = func(a, b time.Time) error {
		calls++
		if calls > 64 {
			return fmt.Errorf("64-request budget exceeded; narrow the interval")
		}
		q := fdsnParams(a, b, min)
		q.Set("limit", "20000")
		q.Set("orderby", "time-asc")
		raw, err := s.Fetch(ctx, "https://earthquake.usgs.gov/fdsnws/event/1/query?"+q.Encode())
		if err != nil {
			return err
		}
		c, err := Parse(raw)
		if err != nil {
			return err
		}
		if len(c.Features) >= 20000 {
			if b.Sub(a) <= time.Millisecond {
				return fmt.Errorf("dense millisecond; incomplete query rejected")
			}
			mid := a.Add(b.Sub(a) / 2).Truncate(time.Millisecond)
			if !mid.After(a) {
				return fmt.Errorf("partition resolution exceeded")
			}
			if err = part(a, mid); err != nil {
				return err
			}
			return part(mid, b)
		}
		for _, e := range c.Features {
			if e.Properties.Time < a.UnixMilli() || e.Properties.Time >= b.UnixMilli() {
				continue
			}
			old, ok := all[e.ID]
			if !ok || e.Properties.Updated >= old.Properties.Updated {
				all[e.ID] = e
			}
		}
		if len(all) > historyBudget {
			return fmt.Errorf("%d-event budget exceeded; narrow the query", historyBudget)
		}
		s.updateProgress(ctx, func(progress *Progress) { progress.Partitions++; progress.Events = len(all) })
		return nil
	}
	if err := part(start, end); err != nil {
		return Dataset{}, err
	}
	if err := ctx.Err(); err != nil {
		return Dataset{}, err
	}
	c := Collection{Type: "FeatureCollection", Features: []Feature{}}
	for _, e := range all {
		c.Features = append(c.Features, e)
	}
	// Map iteration is unordered; break timestamp ties so unchanged results
	// keep the same serialized payload and content-addressed snapshot ID.
	sort.Slice(c.Features, func(i, j int) bool {
		if c.Features[i].Properties.Time == c.Features[j].Properties.Time {
			return c.Features[i].ID < c.Features[j].ID
		}
		return c.Features[i].Properties.Time < c.Features[j].Properties.Time
	})
	raw, _ := json.Marshal(c)
	return s.Store.Save(query, raw)
}
func ValidID(id string) bool {
	if len(id) < 2 || len(id) > 80 {
		return false
	}
	for _, c := range id {
		if !strings.ContainsRune("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-", c) {
			return false
		}
	}
	return true
}
