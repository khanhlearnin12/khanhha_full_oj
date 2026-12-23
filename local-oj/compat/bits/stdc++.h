// Compatibility <bits/stdc++.h> for macOS Apple Clang / libc++.
// Apple's /usr/bin/g++ is Clang and does not ship GCC's <bits/stdc++.h>.
// The judge automatically adds -I <local-oj/compat> when no compiler with a
// native GNU <bits/stdc++.h> (e.g. Homebrew g++-14/15/16) is available.
#ifndef LOCAL_OJ_BITS_STDC_PLUSPLUS_H
#define LOCAL_OJ_BITS_STDC_PLUSPLUS_H

// C compatibility headers
#include <cassert>
#include <cctype>
#include <cerrno>
#include <cfloat>
#include <cinttypes>
#include <climits>
#include <clocale>
#include <cmath>
#include <csetjmp>
#include <csignal>
#include <cstdarg>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <cwchar>
#include <cwctype>

// Containers, algorithms, strings
#include <algorithm>
#include <any>
#include <array>
#include <bitset>
#include <deque>
#include <forward_list>
#include <initializer_list>
#include <iterator>
#include <list>
#include <map>
#include <memory>
#include <numeric>
#include <optional>
#include <queue>
#include <ratio>
#include <scoped_allocator>
#include <set>
#include <stack>
#include <string>
#include <string_view>
#include <tuple>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <variant>
#include <vector>

// Streams & I/O
#include <iomanip>
#include <ios>
#include <iosfwd>
#include <iostream>
#include <istream>
#include <ostream>
#include <sstream>
#include <streambuf>
#include <fstream>

// Language support / diagnostics
#include <cstddef>
#include <exception>
#include <functional>
#include <limits>
#include <locale>
#include <new>
#include <stdexcept>
#include <system_error>
#include <type_traits>
#include <typeindex>
#include <typeinfo>

// Concurrency & numerics
#include <atomic>
#include <chrono>
#include <complex>
#include <condition_variable>
#include <future>
#include <mutex>
#include <random>
#include <regex>
#include <shared_mutex>
#include <thread>
#include <valarray>

// C++17 additions (guarded for older/partial standard libraries)
#if __cplusplus >= 201703L
#if __has_include(<charconv>)
#include <charconv>
#endif
#if __has_include(<execution>)
#include <execution>
#endif
#if __has_include(<filesystem>)
#include <filesystem>
#endif
#if __has_include(<memory_resource>)
#include <memory_resource>
#endif
#endif

// Deprecated headers still used by some old contest solutions
#if __has_include(<codecvt>)
#include <codecvt>
#endif
#if __has_include(<strstream>)
#include <strstream>
#endif

#endif // LOCAL_OJ_BITS_STDC_PLUSPLUS_H
